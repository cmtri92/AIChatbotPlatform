// Management API — used by the console and for CI/CD automation.
// Auth: Bearer <session token from /api/auth/login> or Bearer <ADMIN_TOKEN> (API key, admin role).
// Project: header "x-project-id" (or ?project=). Defaults to the first project.
const express = require('express');
const store = require('../store');
const auth = require('../auth');
const knowledge = require('../knowledge');
const llm = require('../llm');
const { bus, openSSE } = require('../bus');
const { NODE_TYPES, QUESTION_TYPES } = require('../engine/flowEngine');
const nlu = require('../nlu');
const { CHANNELS } = require('../channels');
const conversations = require('../engine/conversation');
const simulator = require('../simulator');
const i18n = require('../engine/i18n');
const copilot = require('../engine/copilot');

const router = express.Router();
const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => res.status(e.status || 400).json({ error: e.message }));
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const need = (cond, msg, status) => { if (!cond) { const e = new Error(msg); e.status = status; throw e; } };
const INTERNAL_ENDPOINTS = new Set(['playground', 'simulator']);

// ======================= authentication =======================
router.post('/auth/login', wrap((req, res) => {
  const r = auth.login(req.body?.email, req.body?.password);
  need(r, 'Invalid email or password', 401);
  res.json(r);
}));

router.use((req, res, next) => {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  const user = auth.authenticate(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user; next();
});

router.get('/auth/me', (req, res) => res.json(req.user));
router.post('/auth/password', wrap((req, res) => {
  need(!req.user.api, 'API tokens have no password');
  const u = store.get('users', req.user.id);
  need(auth.verifyPassword(req.body?.currentPassword, u.passwordHash), 'Current password is wrong');
  need(String(req.body?.newPassword || '').length >= 8, 'New password must be at least 8 characters');
  store.update('users', u.id, { passwordHash: auth.hashPassword(req.body.newPassword), tokenVersion: (u.tokenVersion || 0) + 1 });
  res.json({ ok: true });
}));

// ======================= project scope =======================
router.use((req, res, next) => {
  const wanted = req.get('x-project-id') || req.query.project;
  const p = (wanted && store.get('projects', wanted)) || store.list('projects')[0];
  req.projectId = p?.id || null;
  next();
});

// ======================= authorization (RBAC) =======================
router.use((req, res, next) => {
  if (!auth.can(req.user.role, req.method, req.path)) return res.status(403).json({ error: `Your role (${req.user.role}) cannot do this` });
  next();
});

// ======================= audit log =======================
router.use((req, res, next) => {
  if (req.method !== 'GET' && !req.path.startsWith('/playground')) {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      store.insert('audit', { ts: store.now(), userId: req.user.id, userName: req.user.name || req.user.email, role: req.user.role, method: req.method, path: req.path, projectId: req.projectId, summary: req.body?.name || req.body?.email || undefined }, 'aud');
      const all = store.list('audit'); if (all.length > 5000) all.slice(0, all.length - 5000).forEach((a) => store.remove('audit', a.id));
    });
  }
  next();
});

const inProject = (req) => (r) => r.projectId === req.projectId;
const scoped = (req, col, id) => { const r = store.get(col, id); return r && r.projectId === req.projectId ? r : null; };
const needProject = (req) => need(req.projectId, 'Create a project first');

router.get('/meta', (req, res) => res.json({
  providers: llm.PROVIDERS, defaultModels: llm.DEFAULT_MODEL, nodeTypes: NODE_TYPES, questionTypes: QUESTION_TYPES,
  systemSlots: ['DATE', 'TIME', 'NUMBER', 'EMAIL', 'PHONE', 'URL'], channels: CHANNELS, roles: auth.ROLES, roleInfo: auth.ROLE_INFO,
  assertions: simulator.ASSERTIONS, languages: i18n.LANG_NAMES, defaultProvider: process.env.DEFAULT_LLM_PROVIDER || 'mock', publicUrl: process.env.PUBLIC_URL || '',
  user: req.user, projectId: req.projectId,
}));

// ======================= projects =======================
router.get('/projects', (req, res) => res.json(store.list('projects').map((p) => ({
  ...p, counts: Object.fromEntries(['agents', 'flows', 'endpoints', 'conversations'].map((c) => [c, store.list(c, (r) => r.projectId === p.id).length])),
}))));
router.post('/projects', wrap((req, res) => {
  need(req.body?.name, 'name is required');
  const p = store.insert('projects', { name: req.body.name, description: req.body.description || '' }, 'proj');
  if (req.body.template === 'demo') require('../seed').seedDemo(p.id);
  res.status(201).json(p);
}));
router.put('/projects/:id', wrap((req, res) => { need(store.get('projects', req.params.id), 'Not found', 404); res.json(store.update('projects', req.params.id, pick(req.body || {}, ['name', 'description']))); }));
router.delete('/projects/:id', wrap((req, res) => {
  need(store.get('projects', req.params.id), 'Not found', 404);
  need(store.list('projects').length > 1, 'You cannot delete the last project');
  store.deleteProject(req.params.id); res.json({ ok: true });
}));

// ======================= users & audit (admin) =======================
router.get('/users', (req, res) => res.json(store.list('users').map(auth.publicUser)));
router.post('/users', wrap((req, res) => {
  const { email, name, role, password } = req.body || {};
  need(/^[^\s@]+@[^\s@]+$/.test(email || ''), 'valid email required');
  need(!store.list('users', (u) => u.email.toLowerCase() === email.toLowerCase()).length, 'email already exists');
  need(auth.ROLES.includes(role), `role must be one of ${auth.ROLES.join(', ')}`);
  need(String(password || '').length >= 8, 'password must be at least 8 characters');
  res.status(201).json(auth.publicUser(store.insert('users', { email, name: name || email, role, passwordHash: auth.hashPassword(password), tokenVersion: 0 }, 'user')));
}));
router.put('/users/:id', wrap((req, res) => {
  const u = store.get('users', req.params.id); need(u, 'Not found', 404);
  const patch = pick(req.body || {}, ['name', 'role', 'disabled']);
  if (patch.role) need(auth.ROLES.includes(patch.role), 'invalid role');
  const admins = store.list('users', (x) => x.role === 'admin' && !x.disabled);
  if (u.role === 'admin' && (patch.role && patch.role !== 'admin' || patch.disabled)) need(admins.length > 1, 'There must be at least one active admin');
  if (req.body?.password) { need(String(req.body.password).length >= 8, 'password must be at least 8 characters'); patch.passwordHash = auth.hashPassword(req.body.password); }
  if (patch.passwordHash || patch.disabled || patch.role) patch.tokenVersion = (u.tokenVersion || 0) + 1; // sign out everywhere
  res.json(auth.publicUser(store.update('users', u.id, patch)));
}));
router.delete('/users/:id', wrap((req, res) => {
  const u = store.get('users', req.params.id); need(u, 'Not found', 404);
  need(u.id !== req.user.id, 'You cannot delete yourself');
  need(u.role !== 'admin' || store.list('users', (x) => x.role === 'admin').length > 1, 'There must be at least one admin');
  res.json({ ok: store.remove('users', u.id) });
}));
router.get('/audit', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  res.json(store.list('audit', (a) => !req.query.projectId || a.projectId === req.query.projectId).slice(-limit).reverse());
});

// ======================= project resources (generic CRUD) =======================
function crud(col, prefix, fields, validateFn) {
  router.get(`/${col}`, (req, res) => res.json(store.list(col, inProject(req))));
  router.get(`/${col}/:id`, (req, res) => { const r = scoped(req, col, req.params.id); r ? res.json(r) : res.status(404).json({ error: 'Not found' }); });
  router.post(`/${col}`, wrap((req, res) => { needProject(req); const d = pick(req.body || {}, fields); validateFn?.(d, true, req); res.status(201).json(store.insert(col, { ...d, projectId: req.projectId }, prefix)); }));
  router.put(`/${col}/:id`, wrap((req, res) => {
    need(scoped(req, col, req.params.id), 'Not found', 404);
    const d = pick(req.body || {}, fields); validateFn?.(d, false, req);
    res.json(store.update(col, req.params.id, d));
  }));
  router.delete(`/${col}/:id`, wrap((req, res) => { need(scoped(req, col, req.params.id), 'Not found', 404); res.json({ ok: store.remove(col, req.params.id) }); }));
}

crud('agents', 'agent', ['name', 'role', 'persona', 'instructions', 'llm', 'tools', 'knowledgeStoreIds', 'handoverEnabled', 'handoverQueue', 'handoffAgentIds', 'handoffDescription', 'guardrails', 'maxSteps', 'memoryWindow', 'knowledgeTopK', 'avatar'], (d, isNew) => {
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
router.post('/flows/:id/nlu', wrap(async (req, res) => { const f = scoped(req, 'flows', req.params.id); need(f, 'Not found', 404); res.json(await nlu.analyze(String(req.body?.text || ''), f)); }));
// Intent trainer: add an example sentence to an intent (creates the intent if needed)
router.post('/flows/:id/intents/:name/examples', wrap((req, res) => {
  const f = scoped(req, 'flows', req.params.id); need(f, 'Not found', 404);
  const text = String(req.body?.text || '').trim(); need(text, 'text required');
  f.intents ||= [];
  let it = f.intents.find((i) => i.name === req.params.name);
  if (!it) { it = { name: req.params.name.replace(/\s+/g, '_'), examples: [] }; f.intents.push(it); }
  if (!it.examples.some((e) => e.toLowerCase() === text.toLowerCase())) it.examples.push(text);
  store.touch(f); res.json(it);
}));

crud('lexicons', 'lex', ['name', 'description', 'entries'], (d, isNew) => {
  if (isNew) need(d.name, 'name is required');
  if (d.entries) need(Array.isArray(d.entries) && d.entries.every((e) => e.keyphrase && e.slot), 'entries must be [{keyphrase, slot, synonyms[]}]');
});

crud('endpoints', 'ep', ['name', 'channel', 'target', 'config', 'enabled', 'snapshotId'], (d, isNew, req) => {
  if (isNew) { need(d.name, 'name is required'); need(CHANNELS.includes(d.channel), `channel must be one of ${CHANNELS.join(', ')}`); }
  if (d.target) { need(['flow', 'agent'].includes(d.target.type), 'target.type must be flow or agent'); need(scoped(req, d.target.type === 'flow' ? 'flows' : 'agents', d.target.id), 'target not found'); }
  if (d.snapshotId) {
    const s = scoped(req, 'snapshots', d.snapshotId); need(s, 'snapshot not found');
    if (d.target) need((s.data[d.target.type === 'flow' ? 'flows' : 'agents'] || []).some((x) => x.id === d.target.id), 'the target does not exist in that snapshot');
  }
  if (d.snapshotId === '') d.snapshotId = null;
});

// ---- project settings (languages, copilot, CSAT, queues) ----
router.get('/settings', (req, res) => res.json(i18n.settingsOf(req.projectId)));
router.put('/settings', wrap((req, res) => {
  const p = store.get('projects', req.projectId); need(p, 'No project');
  const b = req.body || {};
  const cur = p.settings || {};
  const next = { ...cur, ...pick(b, ['defaultLocale', 'locales', 'autoTranslate', 'translationAgentId', 'copilotAgentId', 'csat', 'queues']) };
  if (next.locales) { need(Array.isArray(next.locales) && next.locales.length, 'locales must be a non-empty array'); next.locales = [...new Set(next.locales.map((l) => String(l).slice(0, 5).toLowerCase()))]; }
  if (next.defaultLocale && next.locales && !next.locales.includes(next.defaultLocale)) next.locales.unshift(next.defaultLocale);
  if (next.queues) next.queues = [...new Set(next.queues.map((q) => String(q).trim()).filter(Boolean))];
  store.update('projects', p.id, { settings: next });
  res.json(i18n.settingsOf(p.id));
}));

// ---- canned responses (live agent quick replies) ----
crud('cannedResponses', 'cr', ['title', 'text', 'shortcut', 'queue'], (d, isNew) => { if (isNew) { need(d.title, 'title is required'); need(d.text, 'text is required'); } });

// ---- contact profiles ----
router.get('/profiles', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const rows = store.list('profiles', (p) => p.projectId === req.projectId && (!q || JSON.stringify(p).toLowerCase().includes(q)));
  res.json(rows.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1)).slice(0, 300));
});
router.get('/profiles/:id', (req, res) => {
  const p = scoped(req, 'profiles', req.params.id); if (!p) return res.status(404).json({ error: 'Not found' });
  res.json({ ...p, conversationList: store.list('conversations', (c) => c.profileId === p.id).map(conversations.summary) });
});
router.put('/profiles/:id', wrap((req, res) => { need(scoped(req, 'profiles', req.params.id), 'Not found', 404); need(req.body?.data && typeof req.body.data === 'object', 'data object required'); res.json(store.update('profiles', req.params.id, { data: req.body.data })); }));
router.delete('/profiles/:id', wrap((req, res) => { need(scoped(req, 'profiles', req.params.id), 'Not found', 404); res.json({ ok: store.remove('profiles', req.params.id) }); }));

// ---- knowledge ----
crud('knowledgeStores', 'ks', ['name', 'description']);
router.get('/knowledgeStores/:id/sources', (req, res) => res.json(store.list('knowledgeSources', (s) => s.storeId === req.params.id && s.projectId === req.projectId).map(({ chunks, ...s }) => ({ ...s, chunkCount: chunks.length }))));
router.post('/knowledgeStores/:id/sources', wrap(async (req, res) => {
  need(scoped(req, 'knowledgeStores', req.params.id), 'Store not found', 404);
  const { title, text, url } = req.body || {};
  const src = url ? await knowledge.addUrlSource(req.params.id, url, title) : (need(text, 'text or url required'), knowledge.addSource(req.params.id, { title, text }));
  res.status(201).json({ ...src, chunks: undefined, chunkCount: src.chunks.length });
}));
router.delete('/knowledgeSources/:id', wrap((req, res) => { need(scoped(req, 'knowledgeSources', req.params.id), 'Not found', 404); res.json({ ok: store.remove('knowledgeSources', req.params.id) }); }));
router.post('/knowledgeStores/:id/search', wrap((req, res) => { need(scoped(req, 'knowledgeStores', req.params.id), 'Not found', 404); res.json(knowledge.search([req.params.id], req.body?.query || '', req.body?.k || 5)); }));

// ======================= conversations & live inbox =======================
router.get('/conversations', (req, res) => {
  const { status, channel, endpointId, q, queue, assignee } = req.query;
  let rows = store.list('conversations', (c) => c.projectId === req.projectId && !INTERNAL_ENDPOINTS.has(c.endpointId) && (!status || status.split(',').includes(c.status)) && (!channel || c.channel === channel) && (!endpointId || c.endpointId === endpointId)
    && (!queue || (c.handover?.queue || 'default') === queue)
    && (!assignee || (assignee === 'me' ? c.handover?.assigneeId === req.user.id : assignee === 'unassigned' ? !c.handover?.assigneeId : c.handover?.assigneeId === assignee)));
  if (channel === 'playground') rows = store.list('conversations', (c) => c.projectId === req.projectId && c.endpointId === 'playground');
  if (q) rows = rows.filter((c) => c.messages.some((m) => (m.text || '').toLowerCase().includes(String(q).toLowerCase())));
  res.json(rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 300).map(conversations.summary));
});
router.get('/conversations/:id', (req, res) => {
  const c = scoped(req, 'conversations', req.params.id); if (!c) return res.status(404).json({ error: 'Not found' });
  const { agentMemory, ...rest } = c; res.json(rest);
});
const conv = (req) => { const c = scoped(req, 'conversations', req.params.id); need(c, 'Conversation not found', 404); return c; };
const agentName = (req) => req.body?.agentName || req.user.name || 'Agent';
router.post('/conversations/:id/reply', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => { need(req.body?.text, 'text required'); res.json(conversations.liveReply(c, String(req.body.text), agentName(req), req.user.id)); })));
router.post('/conversations/:id/takeover', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => { if (!c.handover) { c.handover = { requestedAt: store.now(), queue: 'default', reason: 'manual takeover' }; c.handoverCount = (c.handoverCount || 0) + 1; } c.handover.assignee = agentName(req); c.handover.assigneeId = req.user.id; c.handover.acceptedAt = store.now(); conversations.setStatus(c, 'human', `${c.handover.assignee} joined the conversation`); res.json(conversations.summary(c)); })));
router.post('/conversations/:id/assign', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => {
  need(c.handover, 'Conversation is not in the inbox');
  const uid = req.body?.userId || req.user.id;
  if (uid !== req.user.id) need(['admin', 'builder'].includes(req.user.role), 'Only admins/builders can assign to others');
  const u = uid === req.user.id ? req.user : store.get('users', uid); need(u, 'User not found');
  c.handover.assigneeId = u.id; c.handover.assignee = u.name || u.email;
  if (req.body?.queue) c.handover.queue = String(req.body.queue);
  conversations.addMessage(c, { role: 'system', text: `Assigned to ${c.handover.assignee}${req.body?.queue ? ` · queue ${req.body.queue}` : ''}` });
  conversations.setStatus(c, c.status); res.json(conversations.summary(c));
})));
router.post('/conversations/:id/note', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => { need(req.body?.text, 'text required'); res.json(conversations.addNote(c, String(req.body.text), agentName(req))); })));
router.post('/conversations/:id/copilot/suggest', wrap(async (req, res) => res.json(await copilot.suggest(conv(req)))));
router.post('/conversations/:id/copilot/summary', wrap(async (req, res) => { const c = conv(req); const s = await copilot.summarize(c); if (c.handover) { c.handover.aiSummary = s; store.touch(c); } res.json({ summary: s }); }));
router.post('/conversations/:id/release', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => { conversations.setStatus(c, 'bot', 'Conversation returned to the virtual agent'); res.json(conversations.summary(c)); })));
router.post('/conversations/:id/close', wrap(async (req, res) => conversations.withConversation(conv(req), (c) => { conversations.close(c, agentName(req)); res.json(conversations.summary(c)); })));
router.delete('/conversations/:id', wrap((req, res) => { conv(req); res.json({ ok: store.remove('conversations', req.params.id) }); }));

// ---- playground ----
router.post('/playground', wrap(async (req, res) => {
  needProject(req);
  const { target, sessionId, text, reset, snapshotId } = req.body || {};
  need(target?.type && target?.id, 'target required');
  const ext = `pg_${req.user.id}_${sessionId || 'default'}`;
  if (reset) store.list('conversations', (c) => c.endpointId === 'playground' && c.externalId === ext).forEach((c) => store.remove('conversations', c.id));
  if (reset && !text) return res.json({ ok: true });
  if (snapshotId) need(scoped(req, 'snapshots', snapshotId), 'snapshot not found');
  const endpoint = { id: 'playground', projectId: req.projectId, channel: 'playground', target, snapshotId: snapshotId || null, config: {} };
  const r = await conversations.handleInbound({ endpoint, externalId: ext, userId: `tester_${req.user.id}`, text });
  const lastTrace = r.conversation.trace[r.conversation.trace.length - 1];
  const lastUser = [...r.conversation.messages].reverse().find((m) => m.role === 'user');
  const nluStep = (lastTrace?.steps || []).find((x) => x.type === 'nlu');
  res.json({ conversationId: r.conversation.id, status: r.conversation.status, outputs: r.outputs, context: r.conversation.context, nlu: lastUser?.nlu ? { ...lastUser.nlu, slots: nluStep ? Object.fromEntries((nluStep.slots || []).map((k) => [k, true])) : {} } : null, trace: lastTrace?.steps || [] });
}));

// ======================= analytics & insights =======================
const realConversations = (req, days) => {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  return store.list('conversations', (c) => c.projectId === req.projectId && c.createdAt >= since && !INTERNAL_ENDPOINTS.has(c.endpointId));
};
const daysParam = (req) => Math.min(Number(req.query.days) || 14, 90);

router.get('/analytics', (req, res) => {
  const days = daysParam(req);
  const rows = realConversations(req, days);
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
  const intents = {}; const goals = {};
  let unrecognized = 0, nluMsgs = 0;
  for (const c of rows) {
    const seen = new Set();
    for (const m of c.messages) {
      if (m.role !== 'user' || !m.nlu) continue;
      if (!m.nlu.answered) { nluMsgs++; if (!m.nlu.intent) unrecognized++; }
      if (m.nlu.intent && !m.nlu.answered && !seen.has(m.nlu.intent)) { seen.add(m.nlu.intent); intents[m.nlu.intent] = (intents[m.nlu.intent] || 0) + 1; }
    }
    for (const g of c.goals || []) goals[g.name] = (goals[g.name] || 0) + 1;
  }
  res.json({
    days, conversations: rows.length, userMessages: userMsgs,
    avgTurns: rows.length ? Math.round((userMsgs / rows.length) * 10) / 10 : 0,
    handovers: handed.length, containmentRate: rows.length ? Math.round((1 - handed.length / rows.length) * 1000) / 10 : null,
    openInbox: store.list('conversations', (c) => c.projectId === req.projectId && ['handover', 'human'].includes(c.status) && !INTERNAL_ENDPOINTS.has(c.endpointId)).length,
    errors, byDay, byChannel, byEndpoint, intents, goals,
    goalRate: rows.length ? Math.round((rows.filter((c) => c.goals?.length).length / rows.length) * 1000) / 10 : null,
    recognitionRate: nluMsgs ? Math.round(((nluMsgs - unrecognized) / nluMsgs) * 1000) / 10 : null,
    profiles: store.list('profiles', (p) => p.projectId === req.projectId).length,
    csat: (() => {
      const rated = rows.filter((c) => c.rating?.score);
      const dist = [1, 2, 3, 4, 5].map((n) => rated.filter((c) => c.rating.score === n).length);
      return { count: rated.length, avg: rated.length ? Math.round((rated.reduce((a, c) => a + c.rating.score, 0) / rated.length) * 10) / 10 : null, dist };
    })(),
    agents: Object.values(rows.filter((c) => c.handover?.assignee || c.lastAssignee).reduce((acc, c) => {
      const n = c.handover?.assignee || c.lastAssignee;
      const a = (acc[n] ||= { name: n, handled: 0, ratings: [] });
      a.handled++; if (c.rating?.score) a.ratings.push(c.rating.score);
      return acc;
    }, {})).map((a) => ({ name: a.name, handled: a.handled, avgCsat: a.ratings.length ? Math.round((a.ratings.reduce((x, y) => x + y, 0) / a.ratings.length) * 10) / 10 : null })),
    locales: rows.reduce((acc, c) => { if (c.locale) acc[c.locale] = (acc[c.locale] || 0) + 1; return acc; }, {}),
  });
});

// Path analytics for one flow: how many conversations reached each node, and where they dropped off.
router.get('/insights/flows/:id', wrap((req, res) => {
  const flow = scoped(req, 'flows', req.params.id); need(flow, 'Not found', 404);
  const idleMs = (req.query.idleMinutes !== undefined && req.query.idleMinutes !== '' ? Number(req.query.idleMinutes) : 10) * 60e3;
  const nodes = Object.fromEntries((flow.nodes || []).map((n) => [n.id, { visits: 0, dropOffs: 0 }]));
  let reached = 0, completed = 0;
  for (const c of realConversations(req, daysParam(req))) {
    const visited = new Set();
    for (const t of c.trace || []) for (const s of t.steps || []) if (s.type === 'node' && s.flowId === flow.id) visited.add(s.nodeId);
    if (!visited.size) continue;
    reached++;
    for (const id of visited) if (nodes[id]) nodes[id].visits++;
    const idle = Date.now() - new Date(c.updatedAt).getTime() > idleMs;
    const waiting = c.state?.flowId === flow.id && c.state?.waitingNodeId;
    if (c.goals?.length) completed++;
    if (idle && c.status === 'bot' && waiting && nodes[waiting] && !c.goals?.length) nodes[waiting].dropOffs++;
  }
  res.json({ flowId: flow.id, conversations: reached, withGoal: completed, nodes });
}));

// Intent trainer: user messages the NLU did not understand
router.get('/insights/unrecognized', (req, res) => {
  const project = store.get('projects', req.projectId) || {};
  const ignored = new Set((project.ignoredInputs || []).map((x) => x.toLowerCase()));
  const groups = new Map();
  for (const c of realConversations(req, daysParam(req))) {
    if (c.target?.type !== 'flow') continue;
    for (const m of c.messages) {
      if (m.role !== 'user' || !m.nlu || m.nlu.intent || m.nlu.answered || (m.text || '').trim().length < 3) continue;
      const key = m.text.trim().toLowerCase();
      if (ignored.has(key)) continue;
      const g = groups.get(key) || { text: m.text.trim(), count: 0, lastTs: m.ts, flowId: c.target.id, score: m.nlu.score };
      g.count++; if (m.ts > g.lastTs) g.lastTs = m.ts;
      groups.set(key, g);
    }
  }
  res.json([...groups.values()].sort((a, b) => b.count - a.count || (a.lastTs < b.lastTs ? 1 : -1)).slice(0, Number(req.query.limit) || 100));
});
router.post('/insights/unrecognized/ignore', wrap((req, res) => {
  const p = store.get('projects', req.projectId); need(p, 'No project');
  const t = String(req.body?.text || '').trim(); need(t, 'text required');
  p.ignoredInputs = [...new Set([...(p.ignoredInputs || []), t.toLowerCase()])].slice(-2000);
  store.touch(p); res.json({ ok: true });
}));

// ======================= snapshots, publishing, export / import =======================
const snapView = (s) => {
  const { data, ...rest } = s;
  return { ...rest, counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])), deployedTo: store.list('endpoints', (e) => e.snapshotId === s.id).map((e) => ({ id: e.id, name: e.name })) };
};
router.get('/snapshots', (req, res) => res.json(store.list('snapshots', inProject(req)).map(snapView)));
const makeSnapshot = (req, name, description) => store.insert('snapshots', { projectId: req.projectId, name: name || `Snapshot ${new Date().toLocaleString()}`, description: description || '', createdBy: req.user.name || req.user.email, data: store.exportProject(req.projectId) }, 'snap');
router.post('/snapshots', wrap((req, res) => { needProject(req); res.status(201).json(snapView(makeSnapshot(req, req.body?.name, req.body?.description))); }));
router.post('/snapshots/:id/restore', wrap((req, res) => {
  const s = scoped(req, 'snapshots', req.params.id); need(s, 'Snapshot not found', 404);
  // keep current endpoint deployments (which snapshot each endpoint runs)
  const deployed = Object.fromEntries(store.list('endpoints', inProject(req)).map((e) => [e.id, e.snapshotId || null]));
  store.importProject(req.projectId, s.data);
  for (const e of store.list('endpoints', inProject(req))) if (e.id in deployed) e.snapshotId = deployed[e.id];
  store.touch(store.get('projects', req.projectId));
  res.json({ ok: true });
}));
router.delete('/snapshots/:id', wrap((req, res) => {
  const s = scoped(req, 'snapshots', req.params.id); need(s, 'Snapshot not found', 404);
  const used = store.list('endpoints', (e) => e.snapshotId === s.id);
  need(!used.length, `Snapshot is deployed to: ${used.map((e) => e.name).join(', ')}. Deploy another version first.`);
  require('../engine/resolver').forget(s.id);
  res.json({ ok: store.remove('snapshots', s.id) });
}));
// Publish = snapshot the current draft and deploy it to endpoints in one step
router.post('/publish', wrap((req, res) => {
  needProject(req);
  const ids = Array.isArray(req.body?.endpointIds) ? req.body.endpointIds : [];
  const eps = ids.map((id) => scoped(req, 'endpoints', id)); need(eps.every(Boolean), 'endpoint not found');
  const snap = makeSnapshot(req, req.body?.name || `Release ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, req.body?.description);
  for (const e of eps) {
    need((snap.data[e.target.type === 'flow' ? 'flows' : 'agents'] || []).some((x) => x.id === e.target.id), `${e.name}: target missing from snapshot`);
    store.update('endpoints', e.id, { snapshotId: snap.id });
  }
  res.status(201).json(snapView(snap));
}));
router.get('/export', (req, res) => { res.set('content-disposition', 'attachment; filename="mychatbot-project.json"'); res.json(store.exportProject(req.projectId)); });
router.post('/import', wrap((req, res) => { needProject(req); need(req.body && typeof req.body === 'object', 'JSON body required'); store.importProject(req.projectId, req.body); res.json({ ok: true }); }));

// ======================= simulator =======================
crud('simulations', 'sim', ['name', 'description', 'type', 'target', 'snapshotId', 'steps', 'persona', 'mission', 'successCriteria', 'maxTurns', 'firstMessage', 'llmAgentId'], (d, isNew, req) => {
  if (isNew) need(d.name, 'name is required');
  if (d.type) need(['script', 'persona'].includes(d.type), 'type must be script or persona');
  if (d.target) need(['flow', 'agent', 'endpoint'].includes(d.target.type) && scoped(req, { flow: 'flows', agent: 'agents', endpoint: 'endpoints' }[d.target.type], d.target.id), 'target not found');
  if (d.steps) need(Array.isArray(d.steps), 'steps must be an array of {user, expect}');
});
router.post('/simulations/run-all', wrap(async (req, res) => {
  const sims = store.list('simulations', inProject(req));
  const runs = [];
  for (const s of sims) runs.push(await simulator.run(s, req.user.name || 'batch'));
  res.json({ total: runs.length, passed: runs.filter((r) => r.status === 'passed').length, failed: runs.filter((r) => r.status === 'failed').length, errors: runs.filter((r) => r.status === 'error').length, runs: runs.map(({ steps, ...r }) => r) });
}));
router.post('/simulations/from-conversation', wrap((req, res) => {
  const c = scoped(req, 'conversations', req.body?.conversationId); need(c, 'Conversation not found', 404);
  const sim = store.insert('simulations', { projectId: req.projectId, name: req.body?.name || `Test from conversation ${c.id.slice(-6)}`, type: 'script', target: c.endpointId && !INTERNAL_ENDPOINTS.has(c.endpointId) ? { type: 'endpoint', id: c.endpointId } : c.target, steps: simulator.fromConversation(c) }, 'sim');
  res.status(201).json(sim);
}));
router.post('/simulations/:id/run', wrap(async (req, res) => { const s = scoped(req, 'simulations', req.params.id); need(s, 'Not found', 404); res.json(await simulator.run(s, req.user.name || 'manual')); }));
router.get('/simulations/:id/runs', (req, res) => res.json(store.list('simulationRuns', (r) => r.simulationId === req.params.id && r.projectId === req.projectId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(0, 50).map(({ steps, ...r }) => r)));
router.get('/simulationRuns/:id', (req, res) => { const r = scoped(req, 'simulationRuns', req.params.id); r ? res.json(r) : res.status(404).json({ error: 'Not found' }); });

// ======================= realtime events =======================
router.get('/events', (req, res) => {
  const sse = openSSE(req, res);
  const mine = (pid) => !pid || pid === req.projectId;
  const onConv = (e) => { if (mine(e.conversation?.projectId) && !INTERNAL_ENDPOINTS.has(e.conversation?.endpointId)) sse.send('conversation', e); };
  const onMsg = (e) => { if (mine(e.projectId) && !INTERNAL_ENDPOINTS.has(e.endpointId)) sse.send('message', e); };
  bus.on('conversation', onConv); bus.on('message', onMsg);
  sse.onClose(() => { bus.off('conversation', onConv); bus.off('message', onMsg); });
});

module.exports = router;
