// Management API — used by the console and for CI/CD automation.
const express = require('express');
const store = require('../store');
const knowledge = require('../knowledge');
const llm = require('../llm');
const { bus, openSSE } = require('../bus');
const { NODE_TYPES, QUESTION_TYPES } = require('../engine/flowEngine');
const nlu = require('../nlu');
const { CHANNELS } = require('../channels');
const conversations = require('../engine/conversation');

const router = express.Router();
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'admin';

// ---- auth ----
router.use((req, res, next) => {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  if (token !== ADMIN_TOKEN) return res.status(401).json({ error: 'Unauthorized' });
  next();
});

const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const need = (cond, msg) => { if (!cond) throw new Error(msg); };

router.get('/meta', (req, res) => res.json({ providers: llm.PROVIDERS, defaultModels: llm.DEFAULT_MODEL, nodeTypes: NODE_TYPES, questionTypes: QUESTION_TYPES, systemSlots: ['DATE', 'TIME', 'NUMBER', 'EMAIL', 'PHONE', 'URL'], channels: CHANNELS, defaultProvider: process.env.DEFAULT_LLM_PROVIDER || 'mock', publicUrl: process.env.PUBLIC_URL || '' }));

// ---- generic CRUD factory ----
function crud(col, prefix, fields, validateFn) {
  router.get(`/${col}`, (req, res) => res.json(store.list(col)));
  router.get(`/${col}/:id`, (req, res) => { const r = store.get(col, req.params.id); r ? res.json(r) : res.status(404).json({ error: 'Not found' }); });
  router.post(`/${col}`, wrap((req, res) => { const d = pick(req.body || {}, fields); validateFn?.(d, true); res.status(201).json(store.insert(col, d, prefix)); }));
  router.put(`/${col}/:id`, wrap((req, res) => {
    need(store.get(col, req.params.id), 'Not found');
    const d = pick(req.body || {}, fields); validateFn?.(d, false);
    res.json(store.update(col, req.params.id, d));
  }));
  router.delete(`/${col}/:id`, (req, res) => res.json({ ok: store.remove(col, req.params.id) }));
}

crud('agents', 'agent', ['name', 'role', 'persona', 'instructions', 'llm', 'tools', 'knowledgeStoreIds', 'handoverEnabled', 'guardrails', 'maxSteps', 'memoryWindow', 'knowledgeTopK', 'avatar'], (d, isNew) => {
  if (isNew) need(d.name, 'name is required');
  if (d.llm?.provider) need(llm.PROVIDERS.includes(d.llm.provider), `provider must be one of ${llm.PROVIDERS.join(', ')}`);
  if (d.tools) need(Array.isArray(d.tools), 'tools must be an array');
});
crud('flows', 'flow', ['name', 'description', 'startNodeId', 'nodes', 'intents', 'lexiconIds', 'nlu'], (d, isNew) => {
  if (isNew) need(d.name, 'name is required');
  if (d.nodes) {
    need(Array.isArray(d.nodes), 'nodes must be an array');
    const ids = new Set();
    for (const n of d.nodes) { need(n.id && !ids.has(n.id), `duplicate or missing node id ${n.id}`); ids.add(n.id); need(NODE_TYPES.includes(n.type), `unknown node type ${n.type}`); }
  }
  if (d.intents) need(Array.isArray(d.intents) && d.intents.every((i) => i && i.name), 'intents must be an array of {name, examples[]}');
  d.nodes ||= isNew ? [] : undefined;
});
// NLU test: what would this flow understand from a sentence?
router.post('/flows/:id/nlu', wrap(async (req, res) => { const f = store.get('flows', req.params.id); need(f, 'Not found'); res.json(await nlu.analyze(String(req.body?.text || ''), f)); }));

// Lexicons (custom slots)
crud('lexicons', 'lex', ['name', 'description', 'entries'], (d, isNew) => {
  if (isNew) need(d.name, 'name is required');
  if (d.entries) need(Array.isArray(d.entries) && d.entries.every((e) => e.keyphrase && e.slot), 'entries must be [{keyphrase, slot, synonyms[]}]');
});

// Contact profiles
router.get('/profiles', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const rows = store.list('profiles', (p) => !q || JSON.stringify(p).toLowerCase().includes(q));
  res.json(rows.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1)).slice(0, 300));
});
router.get('/profiles/:id', (req, res) => {
  const p = store.get('profiles', req.params.id); if (!p) return res.status(404).json({ error: 'Not found' });
  res.json({ ...p, conversationList: store.list('conversations', (c) => c.profileId === p.id).map(conversations.summary) });
});
router.put('/profiles/:id', wrap((req, res) => { need(store.get('profiles', req.params.id), 'Not found'); need(req.body?.data && typeof req.body.data === 'object', 'data object required'); res.json(store.update('profiles', req.params.id, { data: req.body.data })); }));
router.delete('/profiles/:id', (req, res) => res.json({ ok: store.remove('profiles', req.params.id) }));
crud('endpoints', 'ep', ['name', 'channel', 'target', 'config', 'enabled'], (d, isNew) => {
  if (isNew) { need(d.name, 'name is required'); need(CHANNELS.includes(d.channel), `channel must be one of ${CHANNELS.join(', ')}`); }
  if (d.target) { need(['flow', 'agent'].includes(d.target.type), 'target.type must be flow or agent'); need(store.get(d.target.type === 'flow' ? 'flows' : 'agents', d.target.id), 'target not found'); }
});

// ---- knowledge ----
crud('knowledgeStores', 'ks', ['name', 'description']);
router.get('/knowledgeStores/:id/sources', (req, res) => res.json(store.list('knowledgeSources', (s) => s.storeId === req.params.id).map(({ chunks, ...s }) => ({ ...s, chunkCount: chunks.length }))));
router.post('/knowledgeStores/:id/sources', wrap(async (req, res) => {
  need(store.get('knowledgeStores', req.params.id), 'Store not found');
  const { title, text, url } = req.body || {};
  const src = url ? await knowledge.addUrlSource(req.params.id, url, title) : (need(text, 'text or url required'), knowledge.addSource(req.params.id, { title, text }));
  res.status(201).json({ ...src, chunks: undefined, chunkCount: src.chunks.length });
}));
router.delete('/knowledgeSources/:id', (req, res) => res.json({ ok: store.remove('knowledgeSources', req.params.id) }));
router.post('/knowledgeStores/:id/search', (req, res) => res.json(knowledge.search([req.params.id], req.body?.query || '', req.body?.k || 5)));

// ---- conversations & live-agent inbox ----
router.get('/conversations', (req, res) => {
  const { status, channel, endpointId, q } = req.query;
  let rows = store.list('conversations', (c) => (!status || status.split(',').includes(c.status)) && (!channel || c.channel === channel) && (!endpointId || c.endpointId === endpointId));
  if (q) rows = rows.filter((c) => c.messages.some((m) => (m.text || '').toLowerCase().includes(String(q).toLowerCase())));
  res.json(rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 300).map(conversations.summary));
});
router.get('/conversations/:id', (req, res) => {
  const c = store.get('conversations', req.params.id); if (!c) return res.status(404).json({ error: 'Not found' });
  const { agentMemory, ...rest } = c; res.json(rest);
});
const conv = (req) => { const c = store.get('conversations', req.params.id); need(c, 'Conversation not found'); return c; };
router.post('/conversations/:id/reply', wrap((req, res) => { const c = conv(req); need(req.body?.text, 'text required'); res.json(conversations.liveReply(c, String(req.body.text), req.body.agentName || 'Agent')); }));
router.post('/conversations/:id/takeover', wrap((req, res) => { const c = conv(req); if (!c.handover) { c.handover = { requestedAt: store.now(), reason: 'manual takeover' }; c.handoverCount = (c.handoverCount || 0) + 1; } c.handover.assignee = req.body?.agentName || 'Agent'; conversations.setStatus(c, 'human', `${c.handover.assignee} joined the conversation`); res.json(conversations.summary(c)); }));
router.post('/conversations/:id/release', wrap((req, res) => { const c = conv(req); conversations.setStatus(c, 'bot', 'Conversation returned to the virtual agent'); res.json(conversations.summary(c)); }));
router.post('/conversations/:id/close', wrap((req, res) => { const c = conv(req); conversations.setStatus(c, 'closed', 'Conversation closed'); res.json(conversations.summary(c)); }));
router.delete('/conversations/:id', (req, res) => res.json({ ok: store.remove('conversations', req.params.id) }));

// ---- playground (test a flow or agent from the console) ----
router.post('/playground', wrap(async (req, res) => {
  const { target, sessionId, text, reset } = req.body || {};
  need(target?.type && target?.id, 'target required');
  const ext = `pg_${sessionId || 'default'}`;
  if (reset) store.list('conversations', (c) => c.endpointId === 'playground' && c.externalId === ext).forEach((c) => store.remove('conversations', c.id));
  if (reset && !text) return res.json({ ok: true });
  const endpoint = { id: 'playground', channel: 'playground', target, config: {} };
  const r = await conversations.handleInbound({ endpoint, externalId: ext, userId: 'tester', text });
  const lastTrace = r.conversation.trace[r.conversation.trace.length - 1];
  const lastUser = [...r.conversation.messages].reverse().find((m) => m.role === 'user');
  const nluStep = (lastTrace?.steps || []).find((x) => x.type === 'nlu');
  res.json({ conversationId: r.conversation.id, status: r.conversation.status, outputs: r.outputs, context: r.conversation.context, nlu: lastUser?.nlu ? { ...lastUser.nlu, slots: nluStep ? Object.fromEntries((nluStep.slots || []).map((k) => [k, true])) : {} } : null, trace: lastTrace?.steps || [] });
}));

// ---- analytics ----
router.get('/analytics', (req, res) => {
  const days = Math.min(Number(req.query.days) || 14, 90);
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const rows = store.list('conversations', (c) => c.createdAt >= since && c.endpointId !== 'playground');
  const handed = rows.filter((c) => c.handoverCount > 0 || ['handover', 'human'].includes(c.status));
  const userMsgs = rows.reduce((a, c) => a + c.messages.filter((m) => m.role === 'user').length, 0);
  const byDay = {}; const byChannel = {}; const byEndpoint = {};
  for (let i = days - 1; i >= 0; i--) byDay[new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)] = 0;
  for (const c of rows) {
    const d = c.createdAt.slice(0, 10); if (d in byDay) byDay[d]++;
    byChannel[c.channel] = (byChannel[c.channel] || 0) + 1;
    byEndpoint[c.endpointId] = (byEndpoint[c.endpointId] || 0) + 1;
  }
  const errors = rows.filter((c) => c.messages.some((m) => m.data?.error)).length;
  const intents = {};
  const goals = {};
  for (const c of rows) {
    const seen = new Set();
    for (const m of c.messages) if (m.role === 'user' && m.nlu?.intent && !seen.has(m.nlu.intent)) { seen.add(m.nlu.intent); intents[m.nlu.intent] = (intents[m.nlu.intent] || 0) + 1; }
    for (const g of c.goals || []) goals[g.name] = (goals[g.name] || 0) + 1;
  }
  res.json({
    days, conversations: rows.length, userMessages: userMsgs,
    avgTurns: rows.length ? Math.round((userMsgs / rows.length) * 10) / 10 : 0,
    handovers: handed.length, containmentRate: rows.length ? Math.round((1 - handed.length / rows.length) * 1000) / 10 : null,
    openInbox: store.list('conversations', (c) => ['handover', 'human'].includes(c.status)).length,
    errors, byDay, byChannel, byEndpoint, intents, goals, profiles: store.list('profiles').length,
  });
});

// ---- snapshots, export / import ----
router.get('/snapshots', (req, res) => res.json(store.list('snapshots').map(({ data, ...s }) => ({ ...s, counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])) }))));
router.post('/snapshots', (req, res) => res.status(201).json({ ...store.insert('snapshots', { name: req.body?.name || `Snapshot ${new Date().toLocaleString()}`, data: store.exportProject() }, 'snap'), data: undefined }));
router.post('/snapshots/:id/restore', wrap((req, res) => { const s = store.get('snapshots', req.params.id); need(s, 'Snapshot not found'); store.importProject(s.data); res.json({ ok: true }); }));
router.delete('/snapshots/:id', (req, res) => res.json({ ok: store.remove('snapshots', req.params.id) }));
router.get('/export', (req, res) => { res.set('content-disposition', 'attachment; filename="mychatbot-project.json"'); res.json(store.exportProject()); });
router.post('/import', wrap((req, res) => { need(req.body && typeof req.body === 'object', 'JSON body required'); store.importProject(req.body); res.json({ ok: true }); }));

// ---- realtime events for the console ----
router.get('/events', (req, res) => {
  const sse = openSSE(req, res);
  const onConv = (e) => sse.send('conversation', e);
  const onMsg = (e) => sse.send('message', e);
  bus.on('conversation', onConv); bus.on('message', onMsg);
  sse.onClose(() => { bus.off('conversation', onConv); bus.off('message', onMsg); });
});

module.exports = router;
