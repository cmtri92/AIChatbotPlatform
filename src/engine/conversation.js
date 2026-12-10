// Conversation orchestrator: routes inbound messages to the bot (flow or agent)
// or to the live-agent inbox, records transcripts and publishes events.
const store = require('../store');
const { bus } = require('../bus');
const { runFlowTurn } = require('./flowEngine');
const profiles = require('./profiles');
const { R, runWith } = require('./resolver');
const cluster = require('../cluster');
const { runAgentChain } = require('./agentRunner');

const MAX_MESSAGES = 1000;

function findOrCreate({ endpoint, channel, externalId, userId, profile }) {
  let conv = store.list('conversations', (c) => c.endpointId === endpoint.id && c.externalId === externalId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  if (!conv) {
    conv = store.insert('conversations', {
      projectId: endpoint.projectId, endpointId: endpoint.id, channel: channel || endpoint.channel, externalId, userId: userId || externalId,
      profile: profile || {}, target: endpoint.target, status: 'bot', context: {}, state: {}, agentMemory: {},
      messages: [], trace: [], handover: null, rating: null,
    }, 'conv');
    bus.emit('conversation', { type: 'created', conversation: summary(conv) });
  }
  if (!conv.profileId || !store.get('profiles', conv.profileId)) {
    const p = profiles.getOrCreate({ projectId: conv.projectId, userId: conv.userId, channel: conv.channel, defaults: profile });
    if (p) { conv.profileId = p.id; p.conversations = (p.conversations || 0) + 1; store.touch(p); }
  }
  return conv;
}

function addMessage(conv, msg) {
  const m = { id: store.newId('msg'), ts: store.now(), ...msg };
  conv.messages.push(m);
  if (conv.messages.length > MAX_MESSAGES) conv.messages.splice(0, conv.messages.length - MAX_MESSAGES);
  store.touch(conv);
  bus.emit('message', { conversationId: conv.id, projectId: conv.projectId, endpointId: conv.endpointId, externalId: conv.externalId, channel: conv.channel, message: m });
  return m;
}

function summary(c) {
  const last = c.messages[c.messages.length - 1];
  return {
    id: c.id, projectId: c.projectId, endpointId: c.endpointId, snapshotId: c.snapshotId, channel: c.channel, userId: c.userId, status: c.status,
    target: c.target, handover: c.handover, messageCount: c.messages.length, goals: (c.goals || []).map((g) => g.name), profileId: c.profileId, rating: c.rating?.score || null, locale: c.locale || null,
    lastMessage: last ? { role: last.role, text: last.text, ts: last.ts } : null, createdAt: c.createdAt, updatedAt: c.updatedAt,
  };
}

function startHandover(conv, control = {}) {
  conv.status = 'handover';
  conv.handoverCount = (conv.handoverCount || 0) + 1;
  conv.handover = { requestedAt: store.now(), queue: control.queue || 'default', reason: control.reason || '', summary: control.summary || '', assignee: null, assigneeId: null };
  addMessage(conv, { role: 'system', text: `Handover requested${control.reason ? `: ${control.reason}` : ''}` });
  bus.emit('conversation', { type: 'handover', conversation: summary(conv) });
  // Copilot: AI case summary for the human agent (async, best effort)
  require('./copilot').summarize(conv).then((s) => { if (conv.handover) { conv.handover.aiSummary = s; store.touch(conv); bus.emit('conversation', { type: 'updated', conversation: summary(conv) }); } }).catch(() => {});
}

async function runBot(conv, input) {
  const target = conv.target || {};
  if (target.type === 'flow') {
    const r = await runFlowTurn({ conversation: conv, rootFlowId: target.id, input });
    return { outputs: r.outputs, control: r.control, trace: r.trace };
  }
  if (target.type === 'agent') {
    conv.locale = require('./i18n').resolveLocale(conv, input.text, input.data);
    const r = await runAgentChain({ agentId: target.id, conversation: conv, userText: input.text, scopeKey: 'endpoint' });
    return { outputs: r.outputs.map((text) => ({ text })), control: r.control, trace: r.trace };
  }
  throw new Error('Endpoint has no target');
}

/**
 * Process one inbound user message.
 * @returns {Promise<{conversation, outputs: Array<{text,data}>}>}
 */
/**
 * Process one inbound user message. Messages of the same conversation are processed one at a time
 * (in-process, and across instances when Redis is configured).
 */
async function handleInbound(args) {
  const lockKey = `conv:${args.endpoint.id}:${args.externalId}`;
  return cluster.withLock(lockKey, async () => {
    // another instance may have handled the previous message: read the freshest state first
    if (cluster.enabled) await store.refreshOne('conversations', { endpointId: args.endpoint.id, externalId: String(args.externalId) });
    const r = await handleInboundUnlocked(args);
    if (cluster.enabled) await store.flush(); // make our changes visible before releasing the lock
    return r;
  });
}

// Run an operator action (reply, close, …) on a conversation under the same lock
async function withConversation(conv, fn) {
  return cluster.withLock(`conv:${conv.endpointId}:${conv.externalId}`, async () => {
    if (cluster.enabled) await store.refreshOne('conversations', { endpointId: conv.endpointId, externalId: String(conv.externalId) });
    const r = await fn(store.get('conversations', conv.id) || conv);
    if (cluster.enabled) await store.flush();
    return r;
  });
}

async function handleInboundUnlocked({ endpoint, externalId, userId, text, data, profile, channel, channelData }) {
  const conv = findOrCreate({ endpoint, channel, externalId, userId, profile });
  if (channelData) conv.channelData = channelData;
  // keep target in sync with endpoint config for new turns
  conv.target = endpoint.target;
  // CSAT survey answer after a closed live-agent conversation
  if (conv.state?.awaitingCsat) {
    conv.state.awaitingCsat = false;
    const t = String(text || '').trim();
    const score = /^[1-5]\b/.test(t) ? Number(t[0]) : (t.match(/⭐/g) || []).length;
    if (score >= 1 && score <= 5) {
      addMessage(conv, { role: 'user', text: t });
      conv.rating = { score, ts: store.now(), agent: conv.handover?.assignee || conv.lastAssignee || null };
      const thanks = require('./i18n').settingsOf(conv.projectId).csat.thanks;
      addMessage(conv, { role: 'bot', text: thanks });
      store.touch(conv); bus.emit('conversation', { type: 'updated', conversation: summary(conv) });
      return { conversation: conv, outputs: [{ text: thanks }] };
    }
  }
  if (conv.status === 'closed') { conv.status = 'bot'; conv.state = {}; conv.handover = null; }
  const userMsg = addMessage(conv, { role: 'user', text: String(text || ''), data: data || undefined });

  if (conv.status === 'handover' || conv.status === 'human') {
    bus.emit('conversation', { type: 'updated', conversation: summary(conv) });
    return { conversation: conv, outputs: [] };
  }

  const outputs = [];
  try {
    // endpoints bound to a snapshot run that frozen version (published), otherwise the live draft
    conv.snapshotId = endpoint.snapshotId || null;
    const r = await runWith(endpoint.snapshotId, () => runBot(conv, { text: String(text || ''), data }));
    if (conv.lastInput) userMsg.nlu = { intent: conv.lastInput.intent, score: conv.lastInput.intentScore, slots: Object.keys(conv.lastInput.slots || {}), ...(conv.lastInput.answered ? { answered: conv.lastInput.answered } : {}) };
    conv.lastInput = null;
    for (const o of r.outputs) { addMessage(conv, { role: 'bot', text: o.text, data: o.data }); outputs.push(o); }
    if (r.trace?.length) { conv.trace.push({ ts: store.now(), steps: r.trace }); if (conv.trace.length > 100) conv.trace.splice(0, conv.trace.length - 100); }
    if (r.control?.type === 'handover') startHandover(conv, r.control);
  } catch (e) {
    console.error('[bot error]', e.message);
    const fallback = endpoint.config?.errorMessage || "Sorry, something went wrong on my side. Please try again in a moment.";
    addMessage(conv, { role: 'bot', text: fallback, data: { error: true } });
    conv.trace.push({ ts: store.now(), steps: [{ type: 'error', error: e.message }] });
    outputs.push({ text: fallback });
  }
  store.touch(conv);
  bus.emit('conversation', { type: 'updated', conversation: summary(conv) });
  return { conversation: conv, outputs };
}

// ----- live agent actions -----
function liveReply(conv, text, agentName = 'Agent', agentId = null) {
  if (conv.status === 'handover') { conv.status = 'human'; conv.handover = { ...(conv.handover || {}), assignee: agentName, assigneeId: agentId, acceptedAt: store.now() }; }
  conv.lastAssignee = agentName;
  const m = addMessage(conv, { role: 'liveAgent', text, data: { agentName } });
  bus.emit('conversation', { type: 'updated', conversation: summary(conv) });
  return m;
}
function setStatus(conv, status, note) {
  conv.status = status;
  if (status === 'bot') { conv.state = {}; conv.handover = null; }
  if (note) addMessage(conv, { role: 'system', text: note });
  store.touch(conv);
  bus.emit('conversation', { type: 'updated', conversation: summary(conv) });
}

function addNote(conv, text, author) {
  const m = addMessage(conv, { role: 'note', text, data: { author } });
  return m;
}

// Close a conversation; optionally ask the customer for a CSAT rating
function close(conv, agentName) {
  const s = require('./i18n').settingsOf(conv.projectId);
  if (agentName) conv.lastAssignee = conv.handover?.assignee || agentName;
  setStatus(conv, 'closed', 'Conversation closed');
  if (s.csat.enabled && conv.handoverCount > 0 && !['playground', 'simulator'].includes(conv.endpointId)) {
    conv.state = { ...(conv.state || {}), awaitingCsat: true };
    addMessage(conv, { role: 'bot', text: s.csat.question, data: { quickReplies: ['1', '2', '3', '4', '5'], csat: true } });
    store.touch(conv);
  }
}

module.exports = { handleInbound, withConversation, liveReply, setStatus, summary, startHandover, addMessage, addNote, close };
