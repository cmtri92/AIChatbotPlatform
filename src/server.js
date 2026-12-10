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
app.use(express.json({ limit: '5mb' }));

// Permissive CORS for the public channel endpoints so the webchat widget can be embedded anywhere.
app.use('/ep', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-webhook-secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true, uptime: process.uptime() }));
app.use('/api', api);
app.use('/ep', channels.router);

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
