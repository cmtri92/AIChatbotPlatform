// Channel adapters. Each channel exposes inbound routes under /ep/:endpointId/...
// and (for push channels) a deliver() that sends bot/live-agent messages out.
//
//  webchat  – embeddable widget, SSE for realtime replies
//  rest     – synchronous JSON API (+ polling for live-agent messages)
//  webhook  – generic inbound webhook; replies POSTed to config.callbackUrl (or returned sync)
//  telegram – Telegram Bot API webhook
//  whatsapp – WhatsApp Cloud API (Meta) webhook
//  messenger, zalo, teams – see ./extra.js
const express = require('express');
const store = require('../store');
const { bus, openSSE } = require('../bus');
const { handleInbound } = require('../engine/conversation');
const { httpRequest } = require('../util/http');
const extra = require('./extra');

const CHANNELS = ['webchat', 'rest', 'webhook', 'telegram', 'whatsapp', 'messenger', 'zalo', 'teams'];
const PUSH_CHANNELS = ['telegram', 'whatsapp', 'webhook', 'messenger', 'zalo', 'teams'];
const OUTBOUND_ROLES = new Set(['bot', 'liveAgent']);

function getEndpoint(req, res, channel) {
  const ep = store.get('endpoints', req.params.endpointId);
  if (!ep || ep.enabled === false) { res.status(404).json({ error: 'Endpoint not found or disabled' }); return null; }
  if (channel && ep.channel !== channel) { res.status(400).json({ error: `Endpoint is a ${ep.channel} endpoint` }); return null; }
  return ep;
}
const outText = (o) => ({ text: o.text, ...(o.data ? { data: o.data } : {}) });

// ---------- outbound delivery for push channels ----------
async function deliver(conv, message) {
  const ep = store.get('endpoints', conv.endpointId);
  if (!ep) return;
  const cfg = ep.config || {};
  try {
    if (ep.channel === 'telegram' && cfg.telegramBotToken) {
      let text = extra.richToText(message);
      const qr = message.data?.quickReplies;
      const body = { chat_id: conv.externalId, text };
      if (qr?.length) body.reply_markup = { keyboard: [qr.map((q) => ({ text: q }))], one_time_keyboard: true, resize_keyboard: true };
      await httpRequest({ method: 'POST', url: `https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, body });
    } else if (ep.channel === 'whatsapp' && cfg.whatsappToken && cfg.whatsappPhoneNumberId) {
      await httpRequest({
        method: 'POST', url: `https://graph.facebook.com/v21.0/${cfg.whatsappPhoneNumberId}/messages`,
        headers: { authorization: `Bearer ${cfg.whatsappToken}` },
        body: { messaging_product: 'whatsapp', to: conv.externalId, type: 'text', text: { body: extra.richToText(message) } },
      });
    } else if (ep.channel === 'webhook' && cfg.callbackUrl) {
      await httpRequest({
        method: 'POST', url: cfg.callbackUrl, headers: cfg.callbackHeaders || {},
        body: { endpointId: ep.id, sessionId: conv.externalId, userId: conv.userId, role: message.role, text: message.text, textFallback: extra.richToText(message), data: message.data || null, ts: message.ts },
      });
    } else if (extra.DELIVER[ep.channel]) {
      await extra.DELIVER[ep.channel](ep, conv, message);
    }
  } catch (e) { console.error(`[deliver ${ep.channel}]`, e.message); }
}
bus.on('message', ({ conversationId, channel, message, __remote }) => {
  if (__remote) return; // the instance that created the message delivers it
  if (!OUTBOUND_ROLES.has(message.role) || !PUSH_CHANNELS.includes(channel)) return;
  const conv = store.get('conversations', conversationId);
  if (conv) deliver(conv, message);
});

// ---------- routes ----------
const router = express.Router({ mergeParams: true });

// Webchat
router.get('/:endpointId/webchat/config', (req, res) => {
  const ep = getEndpoint(req, res, 'webchat'); if (!ep) return;
  const c = ep.config || {};
  res.json({ name: c.title || ep.name, color: c.color || '#4f46e5', greeting: c.greeting || '', placeholder: c.placeholder || 'Type a message…', startMessage: c.startMessage || '', logoUrl: c.logoUrl || '' });
});
router.get('/:endpointId/webchat/stream', (req, res) => {
  const ep = getEndpoint(req, res, 'webchat'); if (!ep) return;
  const sid = String(req.query.sessionId || '');
  if (!sid) return res.status(400).end();
  const sse = openSSE(req, res);
  const onMsg = ({ endpointId, message, externalId }) => {
    if (endpointId !== ep.id || !OUTBOUND_ROLES.has(message.role)) return;
    if (String(externalId) === sid) sse.send('message', { role: message.role, text: message.text, data: message.data || null, ts: message.ts, id: message.id });
  };
  bus.on('message', onMsg);
  sse.onClose(() => bus.off('message', onMsg));
});
router.get('/:endpointId/webchat/history', (req, res) => {
  const ep = getEndpoint(req, res, 'webchat'); if (!ep) return;
  const conv = store.list('conversations', (c) => c.endpointId === ep.id && c.externalId === String(req.query.sessionId || '')).pop();
  res.json({ messages: (conv?.messages || []).filter((m) => OUTBOUND_ROLES.has(m.role) || m.role === 'user').slice(-50).map((m) => ({ role: m.role, text: m.text, data: m.data || null, ts: m.ts })) });
});
router.post('/:endpointId/webchat/message', async (req, res) => {
  const ep = getEndpoint(req, res, 'webchat'); if (!ep) return;
  const { sessionId, text, data } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: 'sessionId required' });
  // replies stream over SSE; we also return them for clients without SSE
  const r = await handleInbound({ endpoint: ep, externalId: String(sessionId), text: String(text || '').slice(0, 4000), data });
  res.json({ ok: true, status: r.conversation.status, outputs: r.outputs.map(outText) });
});

// REST
router.post('/:endpointId/message', async (req, res) => {
  const ep = getEndpoint(req, res, 'rest'); if (!ep) return;
  const { userId, sessionId, text, data } = req.body || {};
  const ext = String(sessionId || userId || '');
  if (!ext) return res.status(400).json({ error: 'sessionId or userId required' });
  const r = await handleInbound({ endpoint: ep, externalId: ext, userId, text: String(text || '').slice(0, 4000), data });
  res.json({ sessionId: ext, conversationId: r.conversation.id, status: r.conversation.status, outputs: r.outputs.map(outText) });
});
router.get('/:endpointId/sessions/:sessionId/messages', (req, res) => {
  const ep = getEndpoint(req, res); if (!ep) return;
  const conv = store.list('conversations', (c) => c.endpointId === ep.id && c.externalId === req.params.sessionId).pop();
  if (!conv) return res.status(404).json({ error: 'Session not found' });
  const since = req.query.since || '';
  res.json({ status: conv.status, messages: conv.messages.filter((m) => (OUTBOUND_ROLES.has(m.role) || m.role === 'user') && m.ts > since).map((m) => ({ id: m.id, role: m.role, text: m.text, data: m.data || null, ts: m.ts })) });
});

// Generic webhook
router.post('/:endpointId/webhook', async (req, res) => {
  const ep = getEndpoint(req, res, 'webhook'); if (!ep) return;
  const secret = ep.config?.secret;
  if (secret && req.get('x-webhook-secret') !== secret) return res.status(401).json({ error: 'Bad secret' });
  const { userId, sessionId, text, data } = req.body || {};
  const ext = String(sessionId || userId || '');
  if (!ext) return res.status(400).json({ error: 'sessionId or userId required' });
  if (ep.config?.callbackUrl) {
    res.json({ accepted: true });
    handleInbound({ endpoint: ep, externalId: ext, userId, text, data }).catch((e) => console.error(e));
  } else {
    const r = await handleInbound({ endpoint: ep, externalId: ext, userId, text, data });
    res.json({ sessionId: ext, status: r.conversation.status, outputs: r.outputs.map(outText) });
  }
});

// Telegram — set webhook to {PUBLIC_URL}/ep/{id}/telegram
router.post('/:endpointId/telegram', (req, res) => {
  const ep = getEndpoint(req, res, 'telegram'); if (!ep) return;
  const secret = ep.config?.secret;
  if (secret && req.get('x-telegram-bot-api-secret-token') !== secret) return res.status(401).end();
  res.sendStatus(200);
  const msg = req.body?.message;
  if (!msg?.chat?.id || typeof msg.text !== 'string') return;
  handleInbound({ endpoint: ep, externalId: String(msg.chat.id), userId: String(msg.from?.id || msg.chat.id), text: msg.text === '/start' ? (ep.config?.startText || 'hi') : msg.text, profile: { firstName: msg.from?.first_name, username: msg.from?.username } })
    .catch((e) => console.error(e));
});

// WhatsApp Cloud API — verification + inbound
router.get('/:endpointId/whatsapp', (req, res) => {
  const ep = getEndpoint(req, res, 'whatsapp'); if (!ep) return;
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === ep.config?.verifyToken) return res.send(req.query['hub.challenge']);
  res.sendStatus(403);
});
router.post('/:endpointId/whatsapp', (req, res) => {
  const ep = getEndpoint(req, res, 'whatsapp'); if (!ep) return;
  res.sendStatus(200);
  for (const entry of req.body?.entry || []) for (const ch of entry.changes || []) for (const m of ch.value?.messages || []) {
    const text = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    if (!text) continue;
    const name = ch.value?.contacts?.[0]?.profile?.name;
    handleInbound({ endpoint: ep, externalId: m.from, userId: m.from, text, profile: { name } }).catch((e) => console.error(e));
  }
});

router.use(extra.router);

module.exports = { router, CHANNELS, deliver };
