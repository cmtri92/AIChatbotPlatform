// Additional channels: Facebook Messenger, Zalo Official Account, Microsoft Teams (Bot Framework).
// Each maps the platform-neutral output ({text, data:{quickReplies, richMedia}}) to native formats
// and falls back to plain text where the platform has no equivalent.
const crypto = require('crypto');
const express = require('express');
const store = require('../store');
const { handleInbound } = require('../engine/conversation');
const { httpRequest } = require('../util/http');

const router = express.Router({ mergeParams: true });
const GRAPH = 'https://graph.facebook.com/v21.0';

function getEndpoint(req, res, channel) {
  const ep = store.get('endpoints', req.params.endpointId);
  if (!ep || ep.enabled === false || ep.channel !== channel) { res.status(404).json({ error: 'Endpoint not found' }); return null; }
  return ep;
}
const safeEq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---------- plain-text fallback for rich media ----------
function buttonsOf(rm) {
  if (!rm) return [];
  if (rm.type === 'buttons') return rm.buttons || [];
  if (rm.type === 'gallery') return (rm.items || []).flatMap((i) => (i.buttons || []).map((b) => ({ ...b, title: b.type === 'postback' ? (b.payload || b.title) : b.title })));
  if (rm.type === 'list') return (rm.items || []).filter((i) => i.button).map((i) => ({ ...i.button, title: i.button.payload || i.title }));
  return [];
}
function richToText(message) {
  const rm = message.data?.richMedia;
  let t = message.text || '';
  if (!rm) return t;
  if (rm.type === 'gallery' || rm.type === 'list') t += '\n' + (rm.items || []).map((i, n) => `${n + 1}. ${i.title}${i.subtitle ? ` — ${i.subtitle}` : ''}`).join('\n');
  if (rm.type === 'buttons') t += '\n' + (rm.buttons || []).map((b) => (b.type === 'url' ? `• ${b.title}: ${b.url}` : b.type === 'phone' ? `• ${b.title}: ${b.payload}` : `• ${b.title}`)).join('\n');
  if (rm.type === 'image' && rm.url) t += `\n${rm.url}`;
  if (rm.type === 'datePicker') t += '\n(Reply with a date, e.g. 2026-12-24 or "tomorrow")';
  if (rm.type === 'xapp' && rm.url) t += `\n${rm.buttonText || 'Open'}: ${absolute(rm.url)}`;
  return t.trim();
}
const absolute = (u) => (/^https?:/i.test(u || '') ? u : `${process.env.PUBLIC_URL || ''}${u || ''}`);

// =====================================================================
// Facebook Messenger (Meta Graph API)
//   config: pageAccessToken, appSecret (signature check), verifyToken
// =====================================================================
router.get('/:endpointId/messenger', (req, res) => {
  const ep = getEndpoint(req, res, 'messenger'); if (!ep) return;
  if (req.query['hub.mode'] === 'subscribe' && safeEq(req.query['hub.verify_token'], ep.config?.verifyToken)) return res.send(req.query['hub.challenge']);
  res.sendStatus(403);
});
router.post('/:endpointId/messenger', (req, res) => {
  const ep = getEndpoint(req, res, 'messenger'); if (!ep) return;
  const secret = ep.config?.appSecret;
  if (secret) {
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex');
    if (!safeEq(req.get('x-hub-signature-256'), expected)) return res.sendStatus(401);
  }
  res.sendStatus(200);
  for (const entry of req.body?.entry || []) for (const ev of entry.messaging || []) {
    if (ev.message?.is_echo) continue;
    const text = ev.message?.quick_reply?.payload || ev.message?.text || ev.postback?.payload || ev.postback?.title;
    if (!text || !ev.sender?.id) continue;
    handleInbound({ endpoint: ep, externalId: ev.sender.id, userId: ev.sender.id, text }).catch((e) => console.error('[messenger]', e.message));
  }
});
async function deliverMessenger(ep, conv, message) {
  const token = ep.config?.pageAccessToken; if (!token) return;
  const rm = message.data?.richMedia;
  const send = (msg) => httpRequest({ method: 'POST', url: `${GRAPH}/me/messages?access_token=${encodeURIComponent(token)}`, body: { recipient: { id: conv.externalId }, messaging_type: 'RESPONSE', message: msg } });
  const btn = (b) => (b.type === 'url' ? { type: 'web_url', url: b.url, title: b.title.slice(0, 20) } : b.type === 'phone' ? { type: 'phone_number', title: b.title.slice(0, 20), payload: b.payload } : { type: 'postback', title: b.title.slice(0, 20), payload: String(b.payload || b.title).slice(0, 1000) });
  let msg;
  if (rm?.type === 'gallery') {
    msg = { attachment: { type: 'template', payload: { template_type: 'generic', elements: (rm.items || []).slice(0, 10).map((i) => ({ title: i.title.slice(0, 80), subtitle: (i.subtitle || '').slice(0, 80) || undefined, image_url: i.imageUrl || undefined, buttons: (i.buttons || []).slice(0, 3).map(btn) })) } } };
    if (message.text) await send({ text: message.text });
  } else if (rm?.type === 'buttons' && rm.buttons?.length) {
    msg = { attachment: { type: 'template', payload: { template_type: 'button', text: (message.text || rm.text || ' ').slice(0, 640), buttons: rm.buttons.slice(0, 3).map(btn) } } };
  } else if (rm?.type === 'image' && rm.url) {
    if (message.text) await send({ text: message.text });
    msg = { attachment: { type: 'image', payload: { url: rm.url, is_reusable: true } } };
  } else {
    msg = { text: richToText(message).slice(0, 2000) };
  }
  const qr = message.data?.quickReplies;
  if (qr?.length) msg.quick_replies = qr.slice(0, 13).map((q) => ({ content_type: 'text', title: q.slice(0, 20), payload: q }));
  await send(msg);
}

// =====================================================================
// Zalo Official Account (Vietnam) — OA API v3
//   config: oaAccessToken, appId + oaSecretKey (optional signature check)
//   Webhook events: user_send_text (sender.id, message.text)
//   Send: POST https://openapi.zalo.me/v3.0/oa/message/cs  header access_token
// =====================================================================
router.post('/:endpointId/zalo', (req, res) => {
  const ep = getEndpoint(req, res, 'zalo'); if (!ep) return;
  const { appId, oaSecretKey } = ep.config || {};
  if (appId && oaSecretKey) {
    // X-ZEvent-Signature: mac=sha256(appId + rawBody + timestamp + OASecretKey)
    const ts = req.body?.timestamp || '';
    const mac = crypto.createHash('sha256').update(`${appId}${req.rawBody || ''}${ts}${oaSecretKey}`).digest('hex');
    if (!safeEq(String(req.get('x-zevent-signature') || '').replace(/^mac=/, ''), mac)) return res.sendStatus(401);
  }
  res.json({ ok: true });
  const ev = req.body || {};
  if (ev.event_name !== 'user_send_text' || !ev.sender?.id) return;
  handleInbound({ endpoint: ep, externalId: String(ev.sender.id), userId: String(ev.sender.id), text: String(ev.message?.text || '') }).catch((e) => console.error('[zalo]', e.message));
});
async function deliverZalo(ep, conv, message) {
  const token = ep.config?.oaAccessToken; if (!token) return;
  const rm = message.data?.richMedia;
  const call = (msg) => httpRequest({ method: 'POST', url: 'https://openapi.zalo.me/v3.0/oa/message/cs', headers: { access_token: token }, body: { recipient: { user_id: conv.externalId }, message: msg } });
  const qr = message.data?.quickReplies || [];
  const btns = buttonsOf(rm);
  if ((btns.length || qr.length) && rm?.type !== 'gallery') {
    // interactive buttons via template "request_user_info"-free list: use "list" template with query_show actions
    const elements = [...btns, ...qr.map((q) => ({ title: q, type: 'postback', payload: q }))].slice(0, 5).map((b) => ({
      title: b.title,
      default_action: b.type === 'url' ? { type: 'oa.open.url', url: b.url } : b.type === 'phone' ? { type: 'oa.open.phone', payload: { phone_code: b.payload } } : { type: 'oa.query.show', payload: String(b.payload || b.title) },
    }));
    if (message.text || rm?.text) await call({ text: (message.text || rm.text).slice(0, 2000) });
    return call({ attachment: { type: 'template', payload: { template_type: 'list', elements } } });
  }
  return call({ text: richToText(message).slice(0, 2000) });
}

// =====================================================================
// Microsoft Teams / Azure Bot Service (Bot Framework v3 REST)
//   config: appId, appPassword, tenantId (single-tenant bots)
//   Incoming requests carry a JWT signed by Bot Framework — verified against its JWKS.
// =====================================================================
const jwks = { keys: null, at: 0 };
async function botFrameworkKeys() {
  if (jwks.keys && Date.now() - jwks.at < 24 * 3600e3) return jwks.keys;
  const meta = await httpRequest({ url: 'https://login.botframework.com/v1/.well-known/openidconfiguration' });
  const keys = await httpRequest({ url: meta.data.jwks_uri });
  jwks.keys = keys.data.keys; jwks.at = Date.now(); return jwks.keys;
}
async function verifyBotFrameworkJwt(authHeader, appId) {
  const token = String(authHeader || '').replace(/^Bearer\s+/i, '');
  const [h, p, s] = token.split('.'); if (!s) return false;
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  const jwk = (await botFrameworkKeys()).find((k) => k.kid === header.kid); if (!jwk) return false;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
  const now = Date.now() / 1000;
  return ok && payload.aud === appId && payload.exp > now - 300 && ['https://api.botframework.com'].includes(payload.iss);
}
const btTokens = new Map();
async function botToken(cfg) {
  const key = cfg.appId; const c = btTokens.get(key);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  const tenant = cfg.tenantId || 'botframework.com';
  const r = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.appId, client_secret: cfg.appPassword, scope: 'https://api.botframework.com/.default' }),
  });
  const j = await r.json(); if (!r.ok) throw new Error(`Teams token: ${j.error_description || r.status}`);
  btTokens.set(key, { token: j.access_token, exp: Date.now() + j.expires_in * 1000 });
  return j.access_token;
}
router.post('/:endpointId/teams', async (req, res) => {
  const ep = getEndpoint(req, res, 'teams'); if (!ep) return;
  const cfg = ep.config || {};
  if (cfg.appId) {
    try { if (!(await verifyBotFrameworkJwt(req.get('authorization'), cfg.appId))) return res.sendStatus(401); }
    catch (e) { console.error('[teams auth]', e.message); return res.sendStatus(401); }
  }
  res.sendStatus(200);
  const a = req.body || {};
  if (a.type !== 'message') return;
  const text = String(a.text || a.value?.payload || '').replace(/<at>.*?<\/at>/g, '').trim();
  if (!text || !a.conversation?.id) return;
  handleInbound({
    endpoint: ep, externalId: a.conversation.id, userId: a.from?.aadObjectId || a.from?.id, text,
    profile: { name: a.from?.name },
    channelData: { serviceUrl: a.serviceUrl, conversationId: a.conversation.id, bot: a.recipient, replyToId: a.id },
  }).catch((e) => console.error('[teams]', e.message));
});
async function deliverTeams(ep, conv, message) {
  const cfg = ep.config || {}; const cd = conv.channelData || {};
  if (!cfg.appId || !cfg.appPassword || !cd.serviceUrl) return;
  const rm = message.data?.richMedia;
  const action = (b) => (b.type === 'url' ? { type: 'openUrl', title: b.title, value: b.url } : b.type === 'phone' ? { type: 'call', title: b.title, value: `tel:${b.payload}` } : { type: 'imBack', title: b.title, value: String(b.payload || b.title) });
  const activity = { type: 'message', from: cd.bot, text: message.text || '' };
  const qr = message.data?.quickReplies || [];
  if (rm?.type === 'gallery') {
    activity.attachmentLayout = 'carousel';
    activity.attachments = (rm.items || []).map((i) => ({ contentType: 'application/vnd.microsoft.card.hero', content: { title: i.title, subtitle: i.subtitle, images: i.imageUrl ? [{ url: i.imageUrl }] : undefined, buttons: (i.buttons || []).map(action) } }));
  } else if (rm?.type === 'buttons' || qr.length) {
    activity.attachments = [{ contentType: 'application/vnd.microsoft.card.hero', content: { buttons: [...(rm?.type === 'buttons' ? rm.buttons : []), ...qr.map((q) => ({ title: q, type: 'postback', payload: q }))].map(action) } }];
  } else if (rm) {
    activity.text = richToText(message);
  }
  const token = await botToken(cfg);
  await httpRequest({ method: 'POST', url: `${cd.serviceUrl.replace(/\/$/, '')}/v3/conversations/${encodeURIComponent(cd.conversationId)}/activities`, headers: { authorization: `Bearer ${token}` }, body: activity });
}

const DELIVER = { messenger: deliverMessenger, zalo: deliverZalo, teams: deliverTeams };
module.exports = { router, DELIVER, richToText, absolute };
