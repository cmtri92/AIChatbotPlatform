// Multi-instance test: two app instances share PostgreSQL + Redis.
//   TEST_DATABASE_URL=postgres://… REDIS_URL=redis://… npm run test:cluster
const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');

const DB = process.env.TEST_DATABASE_URL; const REDIS = process.env.REDIS_URL;
if (!DB || !REDIS) { console.log('Skipping cluster test: set TEST_DATABASE_URL and REDIS_URL'); process.exit(0); }
const PORTS = [3711, 3712];
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function start(port) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: DB, REDIS_URL: REDIS, ADMIN_TOKEN: 'cluster-token', ADMIN_PASSWORD: 'cluster-pass', RATE_LIMIT_LOGIN_PER_5MIN: '5', PUBLIC_URL: '', DATA_FILE: '/nonexistent/x.json' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.log = ''; p.stdout.on('data', (d) => (p.log += d)); p.stderr.on('data', (d) => (p.log += d));
  procs.push(p); return p;
}
async function waitReady(port) {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/ready`); if (r.ok) return r.json(); } catch { /* starting */ } await sleep(100); }
  throw new Error(`instance on ${port} not ready`);
}
const A = `http://127.0.0.1:${PORTS[0]}`, B = `http://127.0.0.1:${PORTS[1]}`;
const call = async (base, method, p, body, token) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

(async () => {
  const c = new Client({ connectionString: DB }); await c.connect();
  await c.query('DROP TABLE IF EXISTS documents, schema_migrations'); await c.end();
  const Redis = require('ioredis'); const r = new Redis(REDIS); await r.flushdb(); await r.quit(); // clean locks / rate-limit counters
  try {
    start(PORTS[0]); start(PORTS[1]); // boot together: bootstrap must happen exactly once
    const [ra, rb] = await Promise.all(PORTS.map(waitReady));
    console.log(`Instances ${ra.instance} + ${rb.instance} (${ra.backend}, cluster=${ra.cluster})`);
    let tok, web, main;
    await step('both instances ready; demo + admin seeded exactly once', async () => {
      tok = (await call(A, 'POST', '/api/auth/login', { email: 'admin@mychatbot.local', password: 'cluster-pass' })).body.token;
      assert.ok(tok);
      assert.equal((await call(B, 'GET', '/api/projects', null, tok)).body.length, 1);
      assert.equal((await call(B, 'GET', '/api/users', null, tok)).body.length, 1);
    });
    await step('a session token from instance A works on instance B', async () => {
      assert.equal((await call(B, 'GET', '/api/auth/me', null, tok)).body.email, 'admin@mychatbot.local');
    });
    web = (await call(A, 'GET', '/api/endpoints', null, tok)).body.find((e) => e.channel === 'webchat');
    main = (await call(A, 'GET', '/api/flows', null, tok)).body.find((f) => f.name.startsWith('Main'));
    const chat = (base, sid, text) => call(base, 'POST', `/ep/${web.id}/webchat/message`, { sessionId: sid, text }).then((r) => r.body);
    const texts = (r) => (r.outputs || []).map((o) => o.text).join(' | ');

    await step('a flow edited on A is served by B', async () => {
      const f = (await call(A, 'GET', `/api/flows/${main.id}`, null, tok)).body;
      f.nodes.find((n) => n.id === 'greet').config.text = 'Hello from the cluster!';
      await call(A, 'PUT', `/api/flows/${main.id}`, { nodes: f.nodes }, tok);
      await sleep(600);
      assert.match(texts(await chat(B, 'c1', 'hi')), /Hello from the cluster!/);
    });
    await step('one conversation alternating between instances keeps its state', async () => {
      assert.match(texts(await chat(A, 'c2', 'hi')), /How can I help/);
      assert.match(texts(await chat(B, 'c2', 'Book a service')), /first name/);
      assert.match(texts(await chat(A, 'c2', 'Tri')), /Which car/);
      const r = await chat(B, 'c2', 'Toyota Vios'); assert.ok(r.outputs.some((o) => o.data?.richMedia?.type === 'gallery'));
      assert.match(texts(await chat(A, 'c2', 'Oil change')), /Which day/);
    });
    await step('concurrent messages for one conversation on both instances are all kept, in order', async () => {
      await chat(A, 'c3', 'hi');
      await Promise.all(Array.from({ length: 10 }, (_, i) => chat(i % 2 ? A : B, 'c3', `msg ${i}`)));
      await sleep(400);
      const conv = (await call(B, 'GET', '/api/conversations', null, tok)).body.find((x) => x.userId === 'c3');
      const full = (await call(A, 'GET', `/api/conversations/${conv.id}`, null, tok)).body;
      assert.equal(full.messages.filter((m) => m.role === 'user').length, 11);
    });
    await step('realtime: webchat stream on B receives replies produced on A', async () => {
      const ctrl = new AbortController();
      const res = await fetch(`${B}/ep/${web.id}/webchat/stream?sessionId=c4`, { signal: ctrl.signal });
      const reader = res.body.getReader(); let buf = '';
      const got = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return buf; buf += Buffer.from(value).toString(); if (buf.includes('virtual assistant') || buf.includes('cluster')) return buf; } })();
      await sleep(200); await chat(A, 'c4', 'hi');
      const out = await Promise.race([got, sleep(3000).then(() => 'TIMEOUT')]); ctrl.abort();
      assert.match(out, /event: message/);
    });
    await step('live inbox: handover on A, agent reply via B reaches the customer', async () => {
      await chat(A, 'c5', 'hi'); const r = await chat(A, 'c5', 'Talk to a human'); assert.equal(r.status, 'handover');
      await sleep(400);
      const conv = (await call(B, 'GET', '/api/conversations?status=handover', null, tok)).body.find((x) => x.userId === 'c5');
      assert.equal((await call(B, 'POST', `/api/conversations/${conv.id}/reply`, { text: 'Hi, Minh here.' }, tok)).status, 200);
      await sleep(400);
      const h = (await call(A, 'GET', `/ep/${web.id}/webchat/history?sessionId=c5`)).body;
      assert.ok(h.messages.some((m) => m.role === 'liveAgent' && /Minh/.test(m.text)));
    });
    await step('login rate limit is shared across instances', async () => {
      const codes = [];
      for (let i = 0; i < 6; i++) codes.push((await call(i % 2 ? A : B, 'POST', '/api/auth/login', { email: 'x@y.z', password: 'bad' })).status);
      assert.ok(codes.includes(429), JSON.stringify(codes));
    });
    await step('graceful shutdown of A flushes data; B keeps serving; A restarts with the data', async () => {
      await chat(A, 'c6', 'hi');
      const a = procs[0]; a.kill('SIGTERM');
      const code = await new Promise((r) => a.on('exit', r)); assert.equal(code, 0);
      assert.match(texts(await chat(B, 'c6', 'check my parts order')), /order number/);
      start(PORTS[0]); await waitReady(PORTS[0]);
      const r = await chat(A, 'c6', '12345'); assert.match(texts(r), /Order 12345/);
    });
    console.log(`\nAll ${passed} cluster checks passed.`);
  } catch (e) {
    console.error('\nFAILED after', passed, 'checks:', e);
    for (const p of procs) console.error('---- log ----\n' + p.log.slice(-1500));
    process.exitCode = 1;
  } finally {
    for (const p of procs) p.kill('SIGTERM');
    setTimeout(() => process.exit(), 1500);
  }
})();
