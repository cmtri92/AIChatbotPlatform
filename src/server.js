const path = require('path');
const fs = require('fs');
// Minimal .env loader (no dependency). Real environment variables take precedence.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined && m[2] !== '') process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
const express = require('express');
const store = require('./store');
const cluster = require('./cluster');
const { bus } = require('./bus');
const { seedIfEmpty } = require('./seed');
const channels = require('./channels');
const api = require('./routes/api');

const PORT = Number(process.env.PORT || 3000);
const app = express();
app.disable('x-powered-by');
// Behind Docker/Caddy/Nginx: trust private-network proxies for client IPs (rate limits, logs)
app.set('trust proxy', process.env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal');

// ---- security headers ----
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
  if (process.env.HSTS === 'true') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
const consoleHeaders = (req, res, next) => {
  // the console must not be framed; scripts only from this origin
  res.set({ 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
  next();
};

// ---- rate limits (per client IP; shared across instances with Redis) ----
const RL_EP = Number(process.env.RATE_LIMIT_ENDPOINT_PER_MIN ?? 120);
const RL_LOGIN = Number(process.env.RATE_LIMIT_LOGIN_PER_5MIN ?? 10);
app.use('/ep', cluster.rateLimit({ name: 'ep', limit: RL_EP, windowSec: 60, keyFn: (req) => `${req.ip}:${req.path.split('/')[1] || ''}` }));
app.post('/api/auth/login', cluster.rateLimit({ name: 'login', limit: RL_LOGIN, windowSec: 300 }));
app.post('/xapp/:token/submit', cluster.rateLimit({ name: 'xapp', limit: 20, windowSec: 60 }));

app.use(express.json({ limit: '5mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));

// Permissive CORS for the public channel endpoints so the webchat widget can be embedded anywhere.
app.use('/ep', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-webhook-secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// liveness: the process is up.  readiness: storage + Redis reachable (use for load balancers)
app.get('/health', (req, res) => res.json({ ok: true, uptime: process.uptime(), instance: cluster.instanceId }));
app.get('/ready', async (req, res) => {
  const checks = { store: store.isReady(), database: false, redis: !cluster.enabled || false, shuttingDown };
  try { checks.database = await store.backend.ping(); } catch { /* not ready */ }
  try { if (cluster.enabled) checks.redis = await cluster.ping(); } catch { /* not ready */ }
  const ok = checks.store && checks.database && checks.redis && !shuttingDown;
  res.status(ok ? 200 : 503).json({ ok, backend: store.backend.kind, cluster: cluster.enabled, instance: cluster.instanceId, checks });
});
app.use('/api', api);
app.use('/ep', channels.router);
app.use('/xapp', require('./xapp').router);

// Demo MCP server (Streamable HTTP, JSON responses) used by the seeded AI Agent's MCP tool
const MCP_TOOLS = [
  { name: 'check_recalls', description: 'Check open manufacturer recalls for a vehicle by VIN (17 characters).', inputSchema: { type: 'object', properties: { vin: { type: 'string', description: 'Vehicle identification number' } }, required: ['vin'] } },
  { name: 'available_slots', description: 'List free workshop appointment slots for a date (YYYY-MM-DD).', inputSchema: { type: 'object', properties: { date: { type: 'string' } }, required: ['date'] } },
];
app.post('/mock/mcp', (req, res) => {
  const m = req.body || {};
  if (!m.id && m.method?.startsWith('notifications/')) return res.sendStatus(202);
  const ok = (result) => res.json({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') { res.set('mcp-session-id', 'demo-' + Date.now()); return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'autocare-demo', version: '1.0' } }); }
  if (m.method === 'tools/list') return ok({ tools: MCP_TOOLS });
  if (m.method === 'tools/call') {
    const a = m.params?.arguments || {};
    if (m.params?.name === 'check_recalls') {
      const vin = (String(a.vin || '').toUpperCase().match(/[A-HJ-NPR-Z0-9]{17}/) || [])[0];
      if (!vin) return ok({ content: [{ type: 'text', text: 'Please provide the 17-character VIN to check recalls.' }] });
      const open = vin.charCodeAt(16) % 2 === 0;
      return ok({ content: [{ type: 'text', text: open ? `VIN ${vin}: 1 open recall — 24V-117 airbag inflator replacement (free, ~1 hour).` : `VIN ${vin}: no open recalls.` }] });
    }
    if (m.params?.name === 'available_slots') {
      const d = (String(a.date || '').match(/\d{4}-\d{2}-\d{2}/) || [new Date(Date.now() + 864e5).toISOString().slice(0, 10)])[0];
      return ok({ content: [{ type: 'text', text: `Free slots on ${d}: 08:30, 10:00, 13:30, 15:00.` }] });
    }
    return res.json({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Unknown tool' } });
  }
  res.json({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
});

// Demo backend used by the sample flow's HTTP node (stands in for a CRM / DMS)
const appointments = [];
app.post('/mock/appointments', (req, res) => {
  const a = { id: 'APT-' + Math.floor(100000 + Math.random() * 900000), ...req.body, status: 'confirmed' };
  appointments.push(a); res.status(201).json(a);
});
app.get('/mock/orders/:id', (req, res) => {
  const id = req.params.id;
  if (!/^\d{4,}$/.test(id)) return res.status(404).json({ error: 'Order not found' });
  const states = ['Processing', 'Shipped', 'Out for delivery', 'Delivered'];
  res.json({ id, status: states[Number(id) % states.length], eta: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10) });
});

app.use('/webchat', express.static(path.join(__dirname, '..', 'public', 'webchat')));
app.use('/', consoleHeaders, express.static(path.join(__dirname, '..', 'public', 'console')));

// ---- maintenance: data retention (runs on one instance) ----
async function retention() {
  const days = Number(process.env.CONVERSATION_RETENTION_DAYS || 0);
  let removed = 0;
  if (days > 0) {
    const cutoff = new Date(Date.now() - days * 864e5).toISOString();
    removed += store.removeWhere('conversations', (c) => c.updatedAt < cutoff && !['handover', 'human'].includes(c.status));
  }
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  removed += store.removeWhere('xappSessions', (x) => x.expiresAt < dayAgo);
  if (removed) console.log(`[retention] removed ${removed} old records`);
}

// ---- startup ----
let shuttingDown = false;
let server = null;
async function retry(name, fn, attempts = Number(process.env.STARTUP_RETRIES || 20)) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      console.error(`[startup] ${name} not available (attempt ${i}/${attempts}): ${e.message}`);
      if (i >= attempts) throw new Error(`${name}: ${e.message}`);
      await new Promise((r) => setTimeout(r, Math.min(1000 * i, 5000)));
    }
  }
}
const ready = (async () => {
  console.log(`Starting MyChatBot — storage: ${store.backend.kind}${cluster.enabled ? ' + Redis' : ''}`);
  await retry('database', () => store.init());
  await retry('redis', () => cluster.init(store, bus));
  // first start: seed demo + admin exactly once, even when several instances boot together
  await cluster.withLock('bootstrap', async () => {
    if (cluster.enabled) await store.reload();
    seedIfEmpty();
    require('./auth').ensureAdmin();
    require('./auth').secret(); // create the shared session-signing secret once
    await store.flush();
  }, { ttlMs: 60000, waitMs: 120000 });
  const iv = setInterval(() => cluster.runExclusive('retention', 55 * 60e3, retention).catch((e) => console.error('[retention]', e.message)), 60 * 60e3);
  iv.unref();
})();

async function shutdown(signal) {
  if (shuttingDown) return; shuttingDown = true;
  console.log(`${signal} received — shutting down gracefully`);
  const force = setTimeout(() => { console.error('Forced exit'); process.exit(1); }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 10000));
  force.unref();
  try {
    if (server) { server.close(); server.closeIdleConnections?.(); setTimeout(() => server.closeAllConnections?.(), 2000).unref(); }
    await store.close();
    await cluster.close();
  } catch (e) { console.error('[shutdown]', e.message); }
  process.exit(0);
}

if (require.main === module) {
  ready.catch((e) => { console.error(`\nStartup failed: ${e.message}\nCheck your .env (see docs/DEPLOY-DOCKER.md → Troubleshooting).`); process.exit(1); });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(sig));
  ready.then(() => server = app.listen(PORT, () => {
    console.log(`  Storage: ${store.backend.kind}${cluster.enabled ? ` · cluster mode (Redis) · instance ${cluster.instanceId}` : ''}`);
    console.log(`MyChatBot running on http://localhost:${PORT}`);
    console.log(`  Console:  http://localhost:${PORT}/  (login: ${process.env.ADMIN_EMAIL || 'admin@mychatbot.local'} / ${process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN ? '[ADMIN_PASSWORD]' : 'admin — change it!'})`);
    console.log(`  Webchat demo: http://localhost:${PORT}/webchat/demo.html`);
    console.log(`  Default LLM provider: ${process.env.DEFAULT_LLM_PROVIDER || 'mock'}`);
  }));
}

module.exports = { app, store, ready, retention };
