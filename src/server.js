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
const { seedIfEmpty } = require('./seed');
const channels = require('./channels');
const api = require('./routes/api');

const PORT = Number(process.env.PORT || 3000);
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));

// Permissive CORS for the public channel endpoints so the webchat widget can be embedded anywhere.
app.use('/ep', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-webhook-secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true, uptime: process.uptime() }));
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
app.use('/', express.static(path.join(__dirname, '..', 'public', 'console')));

seedIfEmpty();
require('./auth').ensureAdmin();

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`MyChatBot running on http://localhost:${PORT}`);
    console.log(`  Console:  http://localhost:${PORT}/  (login: ${process.env.ADMIN_EMAIL || 'admin@mychatbot.local'} / ${process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN ? '[ADMIN_PASSWORD]' : 'admin — change it!'})`);
    console.log(`  Webchat demo: http://localhost:${PORT}/webchat/demo.html`);
    console.log(`  Default LLM provider: ${process.env.DEFAULT_LLM_PROVIDER || 'mock'}`);
  });
}

module.exports = { app, store };
