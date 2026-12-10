// Simulator — automated regression testing of flows / agents / endpoints.
//  * script:  fixed user messages with assertions per step (deterministic, CI-friendly)
//  * persona: an LLM role-plays a customer with a mission; an LLM judge checks success criteria
const store = require('../store');
const llm = require('../llm');
const conversations = require('../engine/conversation');

const ASSERTIONS = ['contains', 'notContains', 'regex', 'intent', 'status', 'richMedia'];

function virtualEndpoint(sim) {
  const t = sim.target || {};
  if (t.type === 'endpoint') {
    const ep = store.get('endpoints', t.id);
    if (!ep) throw new Error('Target endpoint not found');
    return { id: 'simulator', projectId: sim.projectId, channel: 'simulator', target: ep.target, snapshotId: ep.snapshotId || null, config: ep.config || {} };
  }
  if (!['flow', 'agent'].includes(t.type) || !t.id) throw new Error('Simulation has no target');
  return { id: 'simulator', projectId: sim.projectId, channel: 'simulator', target: t, snapshotId: sim.snapshotId || null, config: {} };
}

function check(expect = {}, turn) {
  const text = turn.bot.join('\n');
  const out = [];
  const add = (label, ok) => out.push({ label, ok: !!ok });
  if (expect.contains) add(`contains "${expect.contains}"`, text.toLowerCase().includes(String(expect.contains).toLowerCase()));
  if (expect.notContains) add(`does not contain "${expect.notContains}"`, !text.toLowerCase().includes(String(expect.notContains).toLowerCase()));
  if (expect.regex) { let ok = false; try { ok = new RegExp(expect.regex, 'i').test(text); } catch { /* invalid */ } add(`matches /${expect.regex}/`, ok); }
  if (expect.intent) add(`intent = ${expect.intent}`, turn.intent === expect.intent);
  if (expect.status) add(`status = ${expect.status}`, turn.status === expect.status);
  if (expect.richMedia) add(`shows ${expect.richMedia}`, turn.richMedia.includes(expect.richMedia));
  return out;
}

async function say(endpoint, externalId, text) {
  const r = await conversations.handleInbound({ endpoint, externalId, userId: externalId, text });
  const userMsg = [...r.conversation.messages].reverse().find((m) => m.role === 'user');
  return {
    conversation: r.conversation,
    turn: {
      user: text, bot: r.outputs.map((o) => o.text).filter(Boolean), status: r.conversation.status,
      intent: userMsg?.nlu?.intent || null, richMedia: r.outputs.map((o) => o.data?.richMedia?.type).filter(Boolean),
    },
  };
}

function cleanup(externalId) {
  for (const c of store.list('conversations', (x) => x.endpointId === 'simulator' && x.externalId === externalId)) {
    if (c.profileId) store.remove('profiles', c.profileId);
    store.remove('conversations', c.id);
  }
}

async function runScript(sim, endpoint, externalId) {
  const steps = [];
  for (const step of sim.steps || []) {
    if (!step.user) continue;
    const { turn } = await say(endpoint, externalId, step.user);
    turn.assertions = check(step.expect, turn);
    steps.push(turn);
  }
  const failed = steps.filter((s) => s.assertions.some((a) => !a.ok));
  return { status: failed.length ? 'failed' : 'passed', steps, reason: failed.length ? `${failed.length} of ${steps.length} steps failed` : `${steps.length} steps passed` };
}

async function runPersona(sim, endpoint, externalId) {
  const agent = sim.llmAgentId ? store.get('agents', sim.llmAgentId) : null;
  const L = agent?.llm || {};
  if (llm.resolve(L).provider === 'mock') return { status: 'error', steps: [], reason: 'Persona simulations need a real LLM — pick an AI Agent with OpenAI/Anthropic/… as "LLM from agent".' };
  const maxTurns = Math.min(Number(sim.maxTurns) || 8, 20);
  const transcript = [];
  const steps = [];
  let next = sim.firstMessage || null;
  for (let i = 0; i < maxTurns; i++) {
    if (!next) {
      const r = await llm.chat(L, { temperature: 0.7, maxTokens: 120, messages: [
        { role: 'system', content: `You are role-playing a CUSTOMER chatting with a company's chatbot.\nPersona: ${sim.persona || 'a typical customer'}\nMission: ${sim.mission || 'get help'}\nWrite ONLY your next chat message (short, natural). If the mission is complete or clearly impossible, reply exactly [DONE].` },
        { role: 'user', content: transcript.length ? transcript.map((t) => `${t.role === 'user' ? 'You' : 'Bot'}: ${t.text}`).join('\n') + '\n\nYour next message:' : 'Start the conversation.' },
      ] });
      next = (r.content || '').trim().replace(/^"|"$/g, '');
    }
    if (!next || next.includes('[DONE]')) break;
    const { turn } = await say(endpoint, externalId, next);
    transcript.push({ role: 'user', text: next }, ...turn.bot.map((b) => ({ role: 'bot', text: b })));
    turn.assertions = [];
    steps.push(turn);
    next = null;
    if (turn.status !== 'bot') break; // handed over
  }
  const j = await llm.chat(L, { temperature: 0, maxTokens: 200, messages: [
    { role: 'system', content: 'You evaluate chatbot conversations. Reply ONLY with JSON: {"passed": true|false, "reason": "<one sentence>"}' },
    { role: 'user', content: `Success criteria: ${sim.successCriteria || sim.mission}\n\nTranscript:\n${transcript.map((t) => `${t.role === 'user' ? 'Customer' : 'Bot'}: ${t.text}`).join('\n')}` },
  ] });
  let verdict = { passed: false, reason: 'Judge returned no verdict' };
  try { verdict = JSON.parse(/\{[\s\S]*\}/.exec(j.content || '')[0]); } catch { /* keep default */ }
  return { status: verdict.passed ? 'passed' : 'failed', steps, reason: verdict.reason };
}

async function run(sim, triggeredBy = 'manual') {
  const startedAt = store.now();
  const externalId = `sim_${store.newId('r').slice(2)}`;
  let result;
  try {
    const endpoint = virtualEndpoint(sim);
    result = sim.type === 'persona' ? await runPersona(sim, endpoint, externalId) : await runScript(sim, endpoint, externalId);
  } catch (e) { result = { status: 'error', steps: [], reason: e.message }; }
  finally { cleanup(externalId); }
  const runRow = store.insert('simulationRuns', { projectId: sim.projectId, simulationId: sim.id, name: sim.name, type: sim.type || 'script', triggeredBy, startedAt, finishedAt: store.now(), ...result }, 'run');
  store.update('simulations', sim.id, { lastRun: { id: runRow.id, status: runRow.status, at: runRow.finishedAt, reason: runRow.reason } });
  // keep the last 50 runs per simulation
  const old = store.list('simulationRuns', (r) => r.simulationId === sim.id).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(50);
  old.forEach((r) => store.remove('simulationRuns', r.id));
  return runRow;
}

// Turn a real conversation into a regression test
function fromConversation(conv) {
  const steps = [];
  const msgs = conv.messages.filter((m) => ['user', 'bot'].includes(m.role));
  msgs.forEach((m, i) => {
    if (m.role !== 'user') return;
    const reply = msgs.slice(i + 1).find((x) => x.role === 'bot');
    const expect = {};
    if (reply?.text) {
      // first words of the reply, cut before anything dynamic (digits)
      const stable = reply.text.split(/\d/)[0].split(/\s+/).slice(0, 6).join(' ').trim();
      if (stable.length >= 4) expect.contains = stable;
    }
    if (m.nlu?.intent) expect.intent = m.nlu.intent;
    steps.push({ user: m.text, expect });
  });
  return steps;
}

module.exports = { run, fromConversation, ASSERTIONS };
