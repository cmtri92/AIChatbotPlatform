// End-to-end smoke test with the offline mock LLM. Run: npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_FILE = path.join(os.tmpdir(), `mychatbot-test-${Date.now()}.json`);
process.env.DEFAULT_LLM_PROVIDER = 'mock';
process.env.ADMIN_TOKEN = 'test-token';

const assert = require('assert');
const { app } = require('../src/server');

let base;
const api = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const texts = (r) => r.outputs.map((o) => o.text).join(' | ');
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

(async () => {
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base;
  try {
    const eps = await api('GET', '/api/endpoints');
    const web = eps.find((e) => e.channel === 'webchat');
    const rest = eps.find((e) => e.channel === 'rest');
    const sid = 'sess-' + Date.now();
    const chat = (text) => fetch(`${base}/ep/${web.id}/webchat/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sid, text }) }).then((r) => r.json());

    const rich = (r, type) => r.outputs.find((o) => o.data?.richMedia?.type === type);
    console.log('Flow: booking sub-flow (Execute Flow, slots, rich media, code, profile, goal)');
    await step('greeting + menu', async () => { const r = await chat('hi'); assert.match(texts(r), /AutoCare/); assert.match(texts(r), /How can I help/); assert.ok(r.outputs.at(-1).data.quickReplies.length); });
    await step('intent -> Execute Flow: Booking', async () => { const r = await chat('Book a service'); assert.match(texts(r), /first name/); });
    await chat('Tri');
    await step('vehicle -> service gallery', async () => { const r = await chat('Toyota Vios 2022'); assert.ok(rich(r, 'gallery')); });
    await step('slot question re-prompts on invalid answer', async () => { const r = await chat('something else'); assert.match(texts(r), /pick one of the services/); });
    await step('lexicon slot answer -> date picker', async () => { const r = await chat('oil please'); assert.ok(rich(r, 'datePicker')); });
    await step('date question understands "next friday"', async () => { const r = await chat('next friday'); assert.match(texts(r), /email/); });
    await step('email validation', async () => { const r = await chat('not-an-email'); assert.match(texts(r), /valid email/); });
    await chat('tri@example.com');
    await step('booking via HTTP node, buttons, return to main flow', async () => {
      const r = await chat('yes'); assert.match(texts(r), /APT-\d+/); assert.ok(rich(r, 'buttons')); assert.match(texts(r), /Anything else/);
    });
    await step('returning customer: profile memory + slots pre-filled by Code node', async () => {
      const r = await chat('I need an oil change tomorrow');
      assert.match(texts(r), /Welcome back, Tri/); assert.match(texts(r), /Oil change for your Toyota Vios 2022/); assert.match(texts(r), /tri@example.com/);
    });
    await step('"no" cancels', async () => { const r = await chat('no'); assert.match(texts(r), /haven't booked/); });

    console.log('Flow: order status, knowledge, AI agent');
    await step('order status (regex question + HTTP)', async () => { await chat('check my parts order'); const r = await chat('it is 12345'); assert.match(texts(r), /Order 12345 is currently/); });
    await step('no intent -> Search Extract Output with sources', async () => {
      const r = await chat('what are your opening hours on saturday'); assert.match(texts(r), /Saturday 8:00/); assert.ok(r.outputs[0].data.sources.length);
    });
    await step('AI Agent node with knowledge tool', async () => { await chat('Ask a question'); const r = await chat('how much is a tire rotation'); assert.match(texts(r), /\$25/); });
    await step('agent exits back to flow', async () => { const r = await chat("that's all, bye"); assert.match(texts(r), /Anything else/); });

    console.log('Escalation');
    await step('3 wrong answers escalate to a human', async () => {
      const sid2 = 'esc-' + Date.now();
      const say = (text) => fetch(`${base}/ep/${web.id}/webchat/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sid2, text }) }).then((x) => x.json());
      await say('hi'); await say('Book a service'); await say('Ann'); await say('Kia Morning');
      await say('x'); await say('y'); const r = await say('z');
      assert.equal(r.status, 'handover'); assert.match(texts(r), /service advisors/);
    });

    console.log('Handover + live agent inbox');
    await step('handover to human', async () => { const r = await chat('Talk to a human'); assert.match(texts(r), /service advisors/); assert.equal(r.status, 'handover'); });
    const inbox = await api('GET', '/api/conversations?status=handover');
    const conv = inbox.find((c) => c.channel === 'webchat');
    await step('appears in inbox', async () => assert.ok(conv));
    await step('user message during handover gets no bot reply', async () => { const r = await chat('hello?'); assert.equal(r.outputs.length, 0); });
    await step('live agent reply visible in history', async () => {
      await api('POST', `/api/conversations/${conv.id}/reply`, { text: 'Hi, this is Minh from AutoCare.', agentName: 'Minh' });
      const h = await fetch(`${base}/ep/${web.id}/webchat/history?sessionId=${sid}`).then((r) => r.json());
      assert.ok(h.messages.some((m) => m.role === 'liveAgent' && /Minh/.test(m.text)));
    });
    await step('release back to bot', async () => { await api('POST', `/api/conversations/${conv.id}/release`); const r = await chat('Ask a question'); assert.match(texts(r), /what would you like to know/i); });

    console.log('NLU, lexicons, profiles');
    const flows = await api('GET', '/api/flows');
    const main = flows.find((f) => f.name.startsWith('Main'));
    await step('NLU test endpoint: intent + custom & system slots', async () => {
      const r = await api('POST', `/api/flows/${main.id}/nlu`, { text: 'I want to book brakes for my Honda next friday at 9am' });
      assert.equal(r.intent, 'book_service'); assert.deepEqual(r.slots.SERVICE, ['Brake inspection']); assert.deepEqual(r.slots.CAR_BRAND, ['Honda']); assert.ok(r.slots.DATE[0].start); assert.equal(r.slots.TIME[0].time, '09:00');
    });
    await step('lexicon CRUD + validation', async () => {
      const l = await api('POST', '/api/lexicons', { name: 'Test', entries: [{ keyphrase: 'Gold', slot: 'TIER', synonyms: ['vip'] }] });
      assert.ok(l.id); await assert.rejects(api('POST', '/api/lexicons', { name: 'Bad', entries: [{ slot: 'X' }] }));
    });
    await step('contact profile stored', async () => {
      const ps = await api('GET', '/api/profiles?q=tri@example.com'); assert.equal(ps.length, 1);
      assert.equal(ps[0].data.firstName, 'Tri'); assert.match(ps[0].data.lastAppointment, /APT-/);
    });

    console.log('REST channel, playground, guardrails');
    await step('REST endpoint -> agent', async () => {
      const r = await fetch(`${base}/ep/${rest.id}/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u1', text: 'how much is a tire rotation' }) }).then((x) => x.json());
      assert.match(texts(r), /\$25/);
    });
    const agents = await api('GET', '/api/agents');
    await step('guardrails block phrase', async () => {
      await api('PUT', `/api/agents/${agents[0].id}`, { guardrails: { blockedPhrases: ['crypto'], blockedMessage: 'Off topic.' } });
      const r = await api('POST', '/api/playground', { target: { type: 'agent', id: agents[0].id }, sessionId: 't', text: 'tell me about crypto' });
      assert.equal(r.outputs[0].text, 'Off topic.');
    });
    await step('playground trace shows tool calls', async () => {
      const r = await api('POST', '/api/playground', { target: { type: 'agent', id: agents[0].id }, sessionId: 't2', text: 'what is your warranty' });
      assert.ok(r.trace.some((s) => s.tool === 'knowledge_search'));
    });

    console.log('Management');
    await step('analytics: goals + intents', async () => { const a = await api('GET', '/api/analytics'); assert.ok(a.conversations >= 2); assert.ok(a.handovers >= 1); assert.equal(a.goals.appointment_booked, 1); assert.ok(a.intents.book_service >= 1); });
    await step('snapshot + restore', async () => {
      const s = await api('POST', '/api/snapshots', { name: 'before' });
      await api('PUT', `/api/agents/${agents[0].id}`, { name: 'Changed' });
      await api('POST', `/api/snapshots/${s.id}/restore`);
      assert.equal((await api('GET', `/api/agents/${agents[0].id}`)).name, 'Ava');
    });
    await step('flow validation rejects bad node', async () => {
      await assert.rejects(api('POST', '/api/flows', { name: 'x', nodes: [{ id: 'a', type: 'nope' }] }));
    });
    await step('auth required', async () => { const r = await fetch(base + '/api/agents'); assert.equal(r.status, 401); });
    console.log(`\nAll ${passed} checks passed.`);
  } catch (e) {
    console.error('\nFAILED after', passed, 'checks:', e);
    process.exitCode = 1;
  } finally {
    server.close();
    try { fs.unlinkSync(process.env.DATA_FILE); } catch {}
    setTimeout(() => process.exit(), 50);
  }
})();
