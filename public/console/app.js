/* MyChatBot management console — vanilla JS SPA, no build step. */
(function () {
  'use strict';
  let TOKEN = localStorage.getItem('mcb_token') || '';
  let PROJECT = localStorage.getItem('mcb_project') || '';
  let META = null;
  let ME = null;
  let PROJECTS = [];
  let events = null;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (ts) => ts ? new Date(ts).toLocaleString() : '';
  const ago = (ts) => { const s = (Date.now() - new Date(ts)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
  const view = () => $('#view');

  function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), 3000); }

  async function api(method, path, body) {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN };
    if (PROJECT) headers['x-project-id'] = PROJECT;
    const r = await fetch('/api' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { logout(); throw new Error('Session expired'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); console.error(e); } };

  // ---------------- auth ----------------
  function logout() { TOKEN = ''; localStorage.removeItem('mcb_token'); events?.close(); events = null; $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
  $('#loginForm').onsubmit = safe(async (e) => {
    e.preventDefault();
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: $('#emailInput').value.trim(), password: $('#passwordInput').value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Login failed', true); return; }
    TOKEN = j.token; localStorage.setItem('mcb_token', TOKEN); $('#passwordInput').value = ''; boot();
  });
  $('#logout').onclick = logout;
  const isRole = (...roles) => ME && roles.includes(ME.role);

  async function boot() {
    try { PROJECTS = await api('GET', '/projects'); } catch { return logout(); }
    if (!PROJECTS.some((p) => p.id === PROJECT)) { PROJECT = PROJECTS[0]?.id || ''; localStorage.setItem('mcb_project', PROJECT); }
    try { META = await api('GET', '/meta'); } catch { return logout(); }
    ME = META.user;
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    renderShell(); connectEvents(); refreshBadge(); route();
  }
  function renderShell() {
    $('#projSel').innerHTML = PROJECTS.map((p) => `<option value="${esc(p.id)}" ${p.id === PROJECT ? 'selected' : ''}>${esc(p.name)}</option>`).join('') + (isRole('admin') ? '<option value="__new">＋ New project…</option><option value="__manage">⚙ Manage projects…</option>' : '');
    $('#userBox').innerHTML = `<b>${esc(ME.name || ME.email)}</b><span class="role ${esc(ME.role)}">${esc(ME.role)}</span>`;
    $$('[data-role]').forEach((el) => el.classList.toggle('hidden', !el.dataset.role.split(',').includes(ME.role)));
  }
  $('#projSel').onchange = safe(async (e) => {
    const v = e.target.value;
    if (v === '__new') {
      e.target.value = PROJECT;
      const name = prompt('Project name'); if (!name) return;
      const demo = confirm('Start from the AutoCare demo? (Cancel = empty project)');
      const p = await api('POST', '/projects', { name, template: demo ? 'demo' : 'empty' });
      PROJECT = p.id;
    } else if (v === '__manage') { e.target.value = PROJECT; go('/projects'); return; }
    else PROJECT = v;
    localStorage.setItem('mcb_project', PROJECT);
    await boot(); go('/dashboard');
  });
  $('#userBox').onclick = safe(async () => {
    if (ME.api) return toast('Signed in with the API token');
    const cur = prompt('Change password — current password:'); if (!cur) return;
    const nu = prompt('New password (min 8 characters):'); if (!nu) return;
    await api('POST', '/auth/password', { currentPassword: cur, newPassword: nu });
    toast('Password changed — please sign in again'); logout();
  });

  // ---------------- realtime ----------------
  const listeners = new Set();
  function connectEvents() {
    events?.close();
    events = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN) + '&project=' + encodeURIComponent(PROJECT));
    const fire = (type) => (e) => { const d = JSON.parse(e.data); listeners.forEach((f) => f(type, d)); if (type === 'conversation') refreshBadge(); };
    events.addEventListener('conversation', fire('conversation'));
    events.addEventListener('message', fire('message'));
  }
  async function refreshBadge() {
    try {
      const rows = await api('GET', '/conversations?status=handover');
      const b = $('#inboxBadge'); b.textContent = rows.length; b.classList.toggle('hidden', !rows.length);
    } catch {}
  }

  // ---------------- router ----------------
  const VIEWS = {};
  let cleanup = null;
  function route() {
    if (cleanup) { cleanup(); cleanup = null; }
    const [name, id] = location.hash.replace(/^#\/?/, '').split('/');
    const v = VIEWS[name] ? name : 'dashboard';
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.v === v));
    view().innerHTML = '<div class="empty">Loading…</div>';
    safe(VIEWS[v])(id ? decodeURIComponent(id) : null);
  }
  window.addEventListener('hashchange', route);
  const go = (h) => { location.hash = h; };

  // ---------------- dashboard ----------------
  VIEWS.dashboard = async () => {
    const [a, eps] = await Promise.all([api('GET', '/analytics?days=14'), api('GET', '/endpoints')]);
    const epName = (id) => eps.find((e) => e.id === id)?.name || id;
    const days = Object.entries(a.byDay); const max = Math.max(1, ...days.map((d) => d[1]));
    const hbars = (obj, label = (k) => k) => { const e = Object.entries(obj).sort((x, y) => y[1] - x[1]); const m = Math.max(1, ...e.map((x) => x[1])); return e.length ? e.map(([k, n]) => `<div class="hbar"><div class="lbl">${esc(label(k))}</div><div class="track"><div class="fill" style="width:${(n / m) * 100}%"></div></div><div class="n">${n}</div></div>`).join('') : '<p class="muted">No data yet</p>'; };
    view().innerHTML = `
      <div class="page-hd"><h1>Dashboard</h1><span class="muted">Last ${a.days} days · excludes playground</span></div>
      <div class="grid g4">
        <div class="card stat"><div class="l">Conversations</div><div class="v">${a.conversations}</div></div>
        <div class="card stat"><div class="l">Containment rate</div><div class="v">${a.containmentRate == null ? '—' : a.containmentRate + '%'}</div><div class="muted small">resolved without a human</div></div>
        <div class="card stat"><div class="l">Handovers</div><div class="v">${a.handovers}</div><div class="muted small">${a.openInbox} waiting/active now</div></div>
        <div class="card stat"><div class="l">Avg. user turns</div><div class="v">${a.avgTurns}</div><div class="muted small">${a.userMessages} user messages · ${a.errors} with errors</div></div>
      </div>
      <div class="card"><h2>Conversations per day</h2>
        <div class="bars">${days.map(([d, n]) => `<div class="b" style="height:${(n / max) * 100}%" title="${d}: ${n}"><span>${n || ''}</span></div>`).join('')}</div>
        <div class="bar-labels">${days.map(([d]) => `<span>${d.slice(5)}</span>`).join('')}</div></div>
      <div class="grid g3">
        <div class="card"><h2>By channel</h2>${hbars(a.byChannel)}</div>
        <div class="card"><h2>By endpoint</h2>${hbars(a.byEndpoint, epName)}</div>
        <div class="card"><h2>Top intents</h2>${hbars(a.intents)}</div>
      </div>
      <div class="grid g2"><div class="card"><h2>Goals reached</h2>${hbars(a.goals || {})}</div><div class="card stat"><div class="l">Contact profiles</div><div class="v">${a.profiles ?? 0}</div><div class="muted small">users the platform remembers</div></div></div>`;
  };

  // ---------------- AI agents ----------------
  VIEWS.agents = async (id) => {
    if (id) return agentEditor(id);
    const agents = await api('GET', '/agents');
    view().innerHTML = `<div class="page-hd"><h1>AI Agents</h1><span class="sp"></span><button class="btn primary" id="newAgent">+ New AI Agent</button></div>
      <div class="card">${agents.length ? `<table><tr><th>Name</th><th>Role</th><th>LLM</th><th>Tools</th><th>Knowledge</th><th>Updated</th></tr>
      ${agents.map((a) => `<tr class="click" data-id="${esc(a.id)}"><td><b>${esc(a.name)}</b></td><td>${esc(a.role || '')}</td><td><span class="pill">${esc(a.llm?.provider || 'mock')}</span> ${esc(a.llm?.model || '')}</td><td>${(a.tools || []).length}</td><td>${(a.knowledgeStoreIds || []).length}</td><td class="muted">${ago(a.updatedAt)}</td></tr>`).join('')}</table>` : '<div class="empty">No AI Agents yet</div>'}</div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/agents/' + tr.dataset.id)));
    $('#newAgent').onclick = safe(async () => { const name = prompt('Agent name', 'New Agent'); if (!name) return; const a = await api('POST', '/agents', { name, llm: { provider: META.defaultProvider }, tools: [], knowledgeStoreIds: [], handoverEnabled: true }); go('/agents/' + a.id); });
  };

  async function agentEditor(id) {
    const [a, stores] = await Promise.all([api('GET', '/agents/' + id), api('GET', '/knowledgeStores')]);
    const L = a.llm || {};
    view().innerHTML = `
      <div class="page-hd"><a href="#/agents">← AI Agents</a><h1>${esc(a.name)}</h1><span class="sp"></span>
        <button class="btn" id="test">▶ Test</button><button class="btn danger" id="del">Delete</button><button class="btn primary" id="save">Save</button></div>
      <div class="grid g2">
        <div class="card"><h2>Persona & job</h2>
          <label>Name<input id="f_name" value="${esc(a.name)}"></label>
          <label>Role <span class="hint">e.g. "customer service agent for ACME"</span><input id="f_role" value="${esc(a.role || '')}"></label>
          <label>Persona & tone<textarea id="f_persona">${esc(a.persona || '')}</textarea></label>
          <label>Job instructions <span class="hint">what the agent should do, step by step</span><textarea id="f_instructions" style="min-height:160px">${esc(a.instructions || '')}</textarea></label>
        </div>
        <div>
          <div class="card"><h2>LLM</h2>
            <div class="grid g2">
              <label>Provider<select id="f_provider">${META.providers.map((p) => `<option ${p === (L.provider || 'mock') ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
              <label>Model <span class="hint">blank = default</span><input id="f_model" value="${esc(L.model || '')}" placeholder="${esc(META.defaultModels[L.provider] || '')}"></label>
              <label>API key env var <span class="hint">recommended</span><input id="f_keyenv" value="${esc(L.apiKeyEnv || '')}" placeholder="e.g. OPENAI_API_KEY"></label>
              <label>Base URL <span class="hint">compatible / Azure</span><input id="f_baseurl" value="${esc(L.baseUrl || '')}"></label>
              <label>Temperature<input id="f_temp" type="number" step="0.1" min="0" max="2" value="${L.temperature ?? 0.3}"></label>
              <label>Max tool steps / turn<input id="f_steps" type="number" min="1" max="15" value="${a.maxSteps || 6}"></label>
            </div>
          </div>
          <div class="card"><h2>Knowledge & handover</h2>
            <div class="chips">${stores.map((s) => `<label class="chip"><input type="checkbox" class="f_ks" value="${esc(s.id)}" ${(a.knowledgeStoreIds || []).includes(s.id) ? 'checked' : ''}>${esc(s.name)}</label>`).join('') || '<span class="muted">No knowledge stores — create one under Knowledge.</span>'}</div>
            <label style="margin-top:12px"><input type="checkbox" id="f_handover" ${a.handoverEnabled !== false ? 'checked' : ''}>Allow handover to human agents</label>
            <label>Guardrails: blocked phrases <span class="hint">comma separated</span><input id="f_blocked" value="${esc((a.guardrails?.blockedPhrases || []).join(', '))}"></label>
            <label>Blocked-topic reply<input id="f_blockedMsg" value="${esc(a.guardrails?.blockedMessage || '')}" placeholder="Sorry, I can't help with that topic."></label>
          </div>
        </div>
      </div>
      <div class="card"><h2>Tools <span class="muted small">HTTP tools the agent can call. Use {{args.x}}, {{context.x}}, {{system.baseUrl}} in url/headers/body.</span></h2>
        <textarea id="f_tools" class="code" style="min-height:220px">${esc(JSON.stringify(a.tools || [], null, 2))}</textarea>
        <div class="row" style="margin-top:8px"><button class="btn sm" id="addTool">+ Insert HTTP tool template</button><span class="muted small">Built-in tools added automatically: knowledge_search, update_context, handover_to_human, exit_agent (in flows).</span></div>
      </div>`;
    $('#addTool').onclick = () => {
      let t; try { t = JSON.parse($('#f_tools').value || '[]'); } catch { return toast('Fix the tools JSON first', true); }
      t.push({ name: 'lookup_customer', type: 'http', description: 'Look up a customer by email', parameters: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] }, config: { method: 'GET', url: 'https://api.example.com/customers?email={{args.email}}', headers: { Authorization: 'Bearer YOUR_KEY' } } });
      $('#f_tools').value = JSON.stringify(t, null, 2);
    };
    const collect = () => {
      let tools; try { tools = JSON.parse($('#f_tools').value || '[]'); } catch { throw new Error('Tools must be valid JSON'); }
      return {
        name: $('#f_name').value.trim(), role: $('#f_role').value, persona: $('#f_persona').value, instructions: $('#f_instructions').value,
        llm: { provider: $('#f_provider').value, model: $('#f_model').value.trim(), apiKeyEnv: $('#f_keyenv').value.trim(), baseUrl: $('#f_baseurl').value.trim(), temperature: Number($('#f_temp').value) },
        maxSteps: Number($('#f_steps').value) || 6, knowledgeStoreIds: $$('.f_ks:checked').map((x) => x.value), handoverEnabled: $('#f_handover').checked,
        guardrails: { blockedPhrases: $('#f_blocked').value.split(',').map((s) => s.trim()).filter(Boolean), blockedMessage: $('#f_blockedMsg').value }, tools,
      };
    };
    $('#save').onclick = safe(async () => { await api('PUT', '/agents/' + id, collect()); toast('Saved'); });
    $('#del').onclick = safe(async () => { if (!confirm('Delete this agent?')) return; await api('DELETE', '/agents/' + id); go('/agents'); });
    $('#test').onclick = safe(async () => { await api('PUT', '/agents/' + id, collect()); openPlayground({ type: 'agent', id }); });
  }

  // ---------------- flows (Cognigy-style chart + node editor) ----------------
  const NODE_META = {
    say: { icon: '💬', color: '#2563eb', group: 'Basic', title: 'Say' },
    question: { icon: '❓', color: '#7c3aed', group: 'Basic', title: 'Question' },
    end: { icon: '⏹', color: '#111827', group: 'Basic', title: 'End' },
    sleep: { icon: '⏱', color: '#64748b', group: 'Basic', title: 'Sleep' },
    condition: { icon: '⑂', color: '#d97706', group: 'Logic', title: 'If' },
    lookup: { icon: '☰', color: '#ea580c', group: 'Logic', title: 'Lookup' },
    goTo: { icon: '↪', color: '#0f766e', group: 'Logic', title: 'Go To' },
    executeFlow: { icon: '⤵', color: '#0f766e', group: 'Logic', title: 'Execute Flow' },
    code: { icon: '</>', color: '#334155', group: 'Logic', title: 'Code' },
    setContext: { icon: '＋', color: '#64748b', group: 'Data', title: 'Add to Context' },
    updateProfile: { icon: '👤', color: '#64748b', group: 'Data', title: 'Update Profile' },
    goal: { icon: '🏁', color: '#16a34a', group: 'Data', title: 'Goal' },
    http: { icon: '⇄', color: '#0891b2', group: 'Services', title: 'HTTP Request' },
    aiAgent: { icon: '🤖', color: '#059669', group: 'AI', title: 'AI Agent' },
    llmPrompt: { icon: '✨', color: '#9333ea', group: 'AI', title: 'LLM Prompt' },
    llmRouter: { icon: '🧭', color: '#db2777', group: 'AI', title: 'AI Router' },
    searchExtract: { icon: '📚', color: '#4f46e5', group: 'AI', title: 'Search Extract Output' },
    handover: { icon: '🎧', color: '#dc2626', group: 'Handover', title: 'Handover to Agent' },
  };
  const RICH_TEMPLATES = {
    buttons: { type: 'buttons', text: 'Choose an option', buttons: [{ title: 'Option A', type: 'postback', payload: 'Option A' }, { title: 'Website', type: 'url', url: 'https://example.com' }] },
    gallery: { type: 'gallery', items: [{ title: 'Card 1', subtitle: 'Description', imageUrl: '', buttons: [{ title: 'Select', type: 'postback', payload: 'Card 1' }] }, { title: 'Card 2', subtitle: 'Description', imageUrl: '', buttons: [{ title: 'Select', type: 'postback', payload: 'Card 2' }] }] },
    list: { type: 'list', header: 'Our services', items: [{ title: 'Item 1', subtitle: 'Details', button: { title: 'Choose', type: 'postback', payload: 'Item 1' } }] },
    image: { type: 'image', url: 'https://example.com/image.png', alt: 'Image' },
    datePicker: { type: 'datePicker', text: 'Pick a date', buttonText: 'Select', minDate: '', maxDate: '' },
  };
  const F = (k, label, type = 'text', extra = {}) => ({ k, label, type, ...extra });
  const RICH = F('richMedia', 'Rich media (webchat)', 'rich');
  const NODE_SCHEMA = {
    say: [F('text', 'Text', 'textarea'), F('quickReplies', 'Quick replies (comma separated)', 'csv'), RICH],
    question: [F('text', 'Question text', 'textarea'), F('type', 'Question type', 'select', { options: () => META.questionTypes }),
      F('slot', 'Slot name (lexicon slot or DATE, NUMBER…)', 'text', { when: (c) => c.type === 'slot' }),
      F('intents', 'Accepted intents (comma separated, blank = any)', 'csv', { when: (c) => c.type === 'intent' }),
      F('pattern', 'Regex pattern', 'text', { when: (c) => c.type === 'regex' }),
      F('entity', 'What to extract (LLM)', 'text', { when: (c) => c.type === 'llm' }), F('agentId', 'Use LLM of agent', 'agent', { when: (c) => c.type === 'llm' }),
      F('saveTo', 'Store answer in context.'), F('profileField', 'Also store in contact profile.'), F('reprompt', 'Re-prompt on invalid answer'),
      F('maxAttempts', 'Escalate after N invalid answers (0 = never)', 'number'), F('quickReplies', 'Quick replies (comma separated)', 'csv'),
      F('intentAttempt', 'Answers are free requests (count in NLU analytics & Intent trainer)', 'bool'), RICH],
    end: [F('text', 'Closing text', 'textarea'), F('quickReplies', 'Quick replies (comma separated)', 'csv'), F('stayInFlow', 'Stay in this flow for the next message (default: return to main flow)', 'bool')],
    sleep: [F('ms', 'Delay (ms, max 5000)', 'number')],
    condition: [F('left', 'Left (e.g. {{input.intent}}, {{context.x}})'), F('op', 'Operator', 'select', { options: ['==', '!=', '>', '<', '>=', '<=', 'contains', 'exists', 'empty', 'matches'] }), F('right', 'Right')],
    lookup: [F('value', 'Value to switch on (default {{input.intent}})'), F('cases', 'Cases', 'cases'), F('default', 'Default →', 'edge')],
    goTo: [F('flowId', 'Flow', 'flow'), F('nodeId', 'Start at node id (optional)'), F('mode', 'Then', 'select', { options: ['continue', 'wait'] })],
    executeFlow: [F('flowId', 'Flow', 'flow'), F('nodeId', 'Start at node id (optional)')],
    code: [F('code', 'JavaScript (async). Available: input, context, profile, actions.output(text, data), actions.setNext(nodeId), actions.log()', 'code'), F('timeoutMs', 'Timeout (ms)', 'number')],
    setContext: [F('key', 'Context key'), F('value', 'Value (JSON or text, templates allowed)'), F('mode', 'Mode', 'select', { options: ['set', 'append', 'remove'] })],
    updateProfile: [F('field', 'Profile field (e.g. firstName, email, vehicle)'), F('value', 'Value (templates allowed)')],
    goal: [F('name', 'Goal name (counted once per conversation in Analytics)')],
    http: [F('method', 'Method', 'select', { options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }), F('url', 'URL'), F('headers', 'Headers (JSON)', 'json'), F('body', 'Body (JSON template)', 'textarea'), F('saveTo', 'Store response in context.'), F('timeoutMs', 'Timeout (ms)', 'number')],
    aiAgent: [F('agentId', 'AI Agent', 'agent'), F('intro', 'Intro message (when not using input)'), F('useInput', 'Pass the current user message to the agent', 'bool')],
    llmPrompt: [F('agentId', 'Use LLM of agent', 'agent'), F('system', 'System prompt', 'textarea'), F('prompt', 'Prompt (templates allowed)', 'textarea'), F('saveTo', 'Store result in context.'), F('output', 'Send result to user', 'bool', { default: true }), F('parseJson', 'Parse JSON result', 'bool'), F('temperature', 'Temperature', 'number')],
    llmRouter: [F('routes', 'Routes', 'routes'), F('agentId', 'Use LLM of agent', 'agent'), F('fallback', 'Fallback →', 'edge')],
    searchExtract: [F('storeIds', 'Knowledge stores', 'stores'), F('query', 'Query (default {{input.text}})'), F('mode', 'Mode', 'select', { options: ['extractOutput', 'extract', 'search'] }), F('agentId', 'Use LLM of agent', 'agent'), F('topK', 'Top K', 'number'), F('instructions', 'Extra answer instructions', 'textarea'), F('notFoundText', 'Text when nothing found'), F('showSources', 'Show sources', 'bool', { default: true }), F('saveTo', 'Store results in context.')],
    handover: [F('text', 'Message to user', 'textarea'), F('queue', 'Queue / reason'), F('summary', 'Summary for the human agent (templates allowed)')],
  };
  const NODE_EDGES = { say: ['next'], question: ['next', 'nextEscalation'], end: [], sleep: ['next'], condition: ['nextTrue', 'nextFalse'], lookup: [], goTo: [], executeFlow: ['next'], code: ['next', 'nextError'], setContext: ['next'], updateProfile: ['next'], goal: ['next'], http: ['next', 'nextError'], aiAgent: ['next'], llmPrompt: ['next', 'nextError'], llmRouter: [], searchExtract: ['next', 'nextNotFound'], handover: [] };
  const EDGE_LABEL = { next: '', nextTrue: 'then', nextFalse: 'else', nextError: 'error', nextEscalation: 'escalate', nextNotFound: 'not found' };
  const meta = (t) => NODE_META[t] || { icon: '•', color: '#94a3b8', title: t };
  const preview = (n) => { const c = n.config || {}; return String(c.text || c.richMedia?.text || c.url || c.prompt || c.name || c.key || c.field || c.value || c.left || (c.code || '').split('\n').find((l) => l && !l.startsWith('//')) || '').replace(/\s+/g, ' ').slice(0, 27) + (String(c.text || c.richMedia?.text || c.url || c.prompt || '').length > 27 ? '…' : ''); };

  VIEWS.flows = async (id) => {
    if (id) return flowEditor(id);
    const flows = await api('GET', '/flows');
    view().innerHTML = `<div class="page-hd"><h1>Flows</h1><span class="sp"></span><button class="btn primary" id="newFlow">+ New Flow</button></div>
      <div class="card">${flows.length ? `<table><tr><th>Name</th><th>Description</th><th>Nodes</th><th>Intents</th><th>Updated</th></tr>${flows.map((f) => `<tr class="click" data-id="${esc(f.id)}"><td><b>${esc(f.name)}</b></td><td class="muted">${esc(f.description || '')}</td><td>${(f.nodes || []).length}</td><td>${(f.intents || []).length}</td><td class="muted">${ago(f.updatedAt)}</td></tr>`).join('')}</table>` : '<div class="empty">No flows yet</div>'}</div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/flows/' + tr.dataset.id)));
    $('#newFlow').onclick = safe(async () => { const name = prompt('Flow name', 'New Flow'); if (!name) return; const f = await api('POST', '/flows', { name, startNodeId: 'start', intents: [], lexiconIds: [], nodes: [{ id: 'start', type: 'say', label: 'Welcome', config: { text: 'Hello! How can I help?' } }] }); go('/flows/' + f.id); });
  };

  async function flowEditor(id) {
    const [flow, agents, flows, stores, lexicons] = await Promise.all([api('GET', '/flows/' + id), api('GET', '/agents'), api('GET', '/flows'), api('GET', '/knowledgeStores'), api('GET', '/lexicons')]);
    let nodes = flow.nodes || [];
    flow.intents ||= []; flow.lexiconIds ||= []; flow.nlu ||= { mode: 'lexical', threshold: 0.4 };
    let selected = null, dirty = false, tab = 'chart', zoom = Number(localStorage.getItem('mcb_zoom') || 1);
    let overlay = sessionStorage.getItem('mcb_overlay') === '1', insight = null;
    sessionStorage.removeItem('mcb_overlay');
    const loadInsight = async () => { insight = await api('GET', `/insights/flows/${id}`).catch(() => null); };
    if (overlay) await loadInsight();
    view().innerHTML = `
      <div class="page-hd"><a href="#/flows">← Flows</a><h1 id="fTitle">${esc(flow.name)}</h1>
        <div class="tabs"><button data-tab="chart" class="on">Chart</button><button data-tab="nlu">NLU</button><button data-tab="settings">Settings</button></div>
        <span class="sp"></span><button class="btn" id="test">▶ Test</button><button class="btn primary" id="save">Save</button></div>
      <div id="tabBody"></div>`;
    const mark = () => { dirty = true; $('#save').textContent = 'Save •'; };
    const byId = (nid) => nodes.find((x) => x.id === nid);
    const edgeOptions = (val) => `<option value="">— none —</option>${nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === val ? 'selected' : ''}>${esc(n.label || n.id)} · ${esc(meta(n.type).title)}</option>`).join('')}`;
    const opt = (list, val, label = (x) => x.name) => `<option value="">— select —</option>${list.map((x) => `<option value="${esc(x.id)}" ${x.id === val ? 'selected' : ''}>${esc(label(x))}</option>`).join('')}`;

    function edgesOf(n) {
      const out = [], c = n.config || {};
      for (const e of NODE_EDGES[n.type] || []) if (n[e]) out.push([n[e], EDGE_LABEL[e] ?? e, e]);
      for (const r of c.routes || []) if (r.next) out.push([r.next, r.label]);
      for (const k of c.cases || []) if (k.next) out.push([k.next, String(k.value)]);
      if (c.fallback) out.push([c.fallback, 'fallback']);
      if (c.default) out.push([c.default, 'default']);
      return out;
    }

    // ---------- Chart ----------
    function renderChart() {
      $('#tabBody').innerHTML = `<div class="flow-ed"><div class="canvas-wrap" id="canvas"></div><aside class="node-panel" id="panel"></aside></div>
        <div class="zoom"><button class="btn sm ${overlay ? 'primary' : ''}" id="ovl" title="Show traffic and drop-offs from Insights">📈 Insights</button><button class="btn sm" data-z="-">−</button><button class="btn sm" data-z="0">${Math.round(zoom * 100)}%</button><button class="btn sm" data-z="+">+</button></div>`;
      $('#ovl').onclick = safe(async () => { overlay = !overlay; if (overlay) await loadInsight(); renderChart(); });
      $$('[data-z]').forEach((b) => (b.onclick = () => { zoom = b.dataset.z === '+' ? Math.min(1.6, zoom + 0.1) : b.dataset.z === '-' ? Math.max(0.4, zoom - 0.1) : 1; localStorage.setItem('mcb_zoom', zoom); renderChart(); }));
      drawGraph(); renderPanel();
    }
    function drawGraph() {
      const start = flow.startNodeId || nodes[0]?.id;
      const depth = {}; const q = start && byId(start) ? [start] : []; if (q.length) depth[start] = 0;
      while (q.length) { const nid = q.shift(); const n = byId(nid); if (!n) continue; for (const [t] of edgesOf(n)) if (depth[t] === undefined && byId(t)) { depth[t] = depth[nid] + 1; q.push(t); } }
      let maxD = Math.max(0, ...Object.values(depth)); const orphans = nodes.filter((n) => depth[n.id] === undefined);
      if (orphans.length) { maxD++; orphans.forEach((n) => (depth[n.id] = maxD)); }
      const rows = {}; for (const n of nodes) (rows[depth[n.id]] ||= []).push(n);
      const W = 200, H = 56, GX = 26, GY = 54, pos = {};
      const widest = Math.max(1, ...Object.values(rows).map((r) => r.length));
      const width = Math.max(widest * (W + GX) + GX, 600);
      const parents = {}; for (const n of nodes) for (const [t] of edgesOf(n)) (parents[t] ||= []).push(n.id);
      Object.keys(rows).map(Number).sort((a, b) => a - b).forEach((d) => {
        const r = rows[d];
        if (d > 0) r.sort((a, b) => { const bc = (x) => { const ps = (parents[x.id] || []).filter((p) => pos[p]); return ps.length ? ps.reduce((s, p) => s + pos[p].x, 0) / ps.length : 1e9; }; return bc(a) - bc(b); });
        const off = (width - r.length * (W + GX) + GX) / 2;
        r.forEach((n, i) => (pos[n.id] = { x: off + i * (W + GX), y: 24 + d * (H + GY) }));
      });
      const height = 60 + (maxD + 1) * (H + GY);
      let svg = `<svg width="${width * zoom}" height="${height * zoom}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#94a3b8"/></marker></defs>`;
      for (const n of nodes) for (const [t, lbl, kind] of edgesOf(n)) {
        const a = pos[n.id], b = pos[t]; if (!a || !b) continue;
        const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y;
        const back = y2 <= y1;
        const d = back ? `M${a.x + W},${a.y + H / 2} C${a.x + W + 70},${a.y + H / 2} ${b.x + W + 70},${b.y + H / 2} ${b.x + W},${b.y + H / 2}` : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
        svg += `<path class="edge ${kind === 'nextError' || kind === 'nextEscalation' ? 'err' : ''} ${back ? 'back' : ''}" d="${d}" marker-end="url(#ar)"/>`;
        if (lbl) svg += `<text class="elabel" x="${back ? a.x + W + 8 : (x1 + x2) / 2 + 4}" y="${back ? a.y + H / 2 - 4 : (y1 + y2) / 2}">${esc(lbl)}</text>`;
      }
      for (const n of nodes) {
        const p = pos[n.id], m = meta(n.type);
        svg += `<g class="gnode ${n.id === selected ? 'sel' : ''}" data-g="${esc(n.id)}">
          <rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="10" stroke="${m.color}"/>
          <rect x="${p.x}" y="${p.y}" width="34" height="${H}" rx="10" fill="${m.color}"/><rect x="${p.x + 24}" y="${p.y}" width="10" height="${H}" fill="${m.color}"/>
          <text x="${p.x + 17}" y="${p.y + H / 2 + 5}" text-anchor="middle" fill="#fff" font-size="14">${esc(m.icon)}</text>
          <text x="${p.x + 42}" y="${p.y + 18}" fill="${m.color}" font-weight="700" font-size="10">${esc(m.title.toUpperCase())}${n.id === start ? '  ★ START' : ''}</text>
          <text x="${p.x + 42}" y="${p.y + 33}" fill="#0f172a" font-size="12" font-weight="600">${esc((n.label || n.id).slice(0, 22))}</text>
          <text x="${p.x + 42}" y="${p.y + 47}" fill="#64748b" font-size="10">${esc(preview(n))}</text>
          ${overlay && insight?.nodes[n.id] ? `<g class="ovl"><rect class="b-visit" x="${p.x + W - 46}" y="${p.y - 9}" width="44" height="17" rx="8"/><text x="${p.x + W - 24}" y="${p.y + 3}" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">👤 ${insight.nodes[n.id].visits}</text>${insight.nodes[n.id].dropOffs ? `<rect class="b-drop" x="${p.x + W - 96}" y="${p.y - 9}" width="46" height="17" rx="8"/><text x="${p.x + W - 73}" y="${p.y + 3}" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">↘ ${insight.nodes[n.id].dropOffs}</text>` : ''}</g>` : ''}</g>
          <g class="plus" data-plus="${esc(n.id)}"><circle cx="${p.x + W / 2}" cy="${p.y + H + 12}" r="9"/><text x="${p.x + W / 2}" y="${p.y + H + 16}" text-anchor="middle">+</text></g>`;
      }
      if (!nodes.length) svg += `<g class="plus" data-plus=""><circle cx="${width / 2}" cy="40" r="14"/><text x="${width / 2}" y="45" text-anchor="middle">+</text></g>`;
      $('#canvas').innerHTML = svg + '</svg>';
      $$('[data-g]').forEach((g) => (g.onclick = (e) => { e.stopPropagation(); selected = g.dataset.g; drawGraph(); renderPanel(); }));
      $$('[data-plus]').forEach((g) => (g.onclick = (e) => { e.stopPropagation(); typeMenu(e, g.dataset.plus); }));
    }
    function typeMenu(e, afterId) {
      $('#typeMenu')?.remove();
      const groups = {}; for (const [t, m] of Object.entries(NODE_META)) (groups[m.group] ||= []).push([t, m]);
      const menu = document.createElement('div'); menu.id = 'typeMenu'; menu.className = 'type-menu';
      menu.innerHTML = Object.entries(groups).map(([g, items]) => `<div class="tm-h">${g}</div>${items.map(([t, m]) => `<button data-t="${t}"><span style="color:${m.color}">${m.icon}</span> ${m.title}</button>`).join('')}`).join('');
      menu.style.left = Math.min(e.clientX, innerWidth - 240) + 'px'; menu.style.top = Math.min(e.clientY, innerHeight - 460) + 'px';
      document.body.appendChild(menu);
      const close = () => { menu.remove(); document.removeEventListener('click', close); };
      setTimeout(() => document.addEventListener('click', close), 0);
      $$('button', menu).forEach((b) => (b.onclick = () => { close(); addNode(b.dataset.t, afterId); }));
    }
    function addNode(type, afterId) {
      let i = 1; while (byId(`${type}${i}`)) i++;
      const n = { id: `${type}${i}`, type, label: `${meta(type).title} ${i}`, config: {} };
      if (type === 'llmRouter') n.config.routes = [];
      if (type === 'lookup') n.config = { value: '{{input.intent}}', cases: [] };
      if (type === 'question') n.config = { type: 'text', text: '' };
      if (type === 'llmPrompt' || type === 'searchExtract') n.config.output = true;
      const parent = afterId ? byId(afterId) : null;
      if (parent && (NODE_EDGES[parent.type] || []).includes('next')) {
        if ((NODE_EDGES[type] || []).includes('next') && parent.next) n.next = parent.next;
        parent.next = n.id;
      }
      if (!nodes.length) flow.startNodeId = n.id;
      nodes.push(n); selected = n.id; mark(); drawGraph(); renderPanel();
    }

    // ---------- Node editor panel ----------
    function fieldHtml(n, f) {
      const c = n.config || {};
      if (f.when && !f.when(c)) return '';
      const v = c[f.k] ?? f.default;
      const at = `data-k="${f.k}" data-t="${f.type}"`;
      switch (f.type) {
        case 'textarea': return `<label>${f.label}<textarea ${at}>${esc(v ?? '')}</textarea></label>`;
        case 'code': return `<label>${f.label}<textarea class="code" style="min-height:180px" spellcheck="false" ${at}>${esc(v ?? '')}</textarea></label>`;
        case 'number': return `<label>${f.label}<input type="number" ${at} value="${esc(v ?? '')}"></label>`;
        case 'select': { const os = typeof f.options === 'function' ? f.options() : f.options; return `<label>${f.label}<select ${at}>${os.map((o) => `<option ${o === (v || os[0]) ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`; }
        case 'csv': return `<label>${f.label}<input ${at} value="${esc((v || []).join(', '))}"></label>`;
        case 'json': return `<label>${f.label}<textarea class="code" ${at}>${esc(v ? JSON.stringify(v, null, 2) : '')}</textarea></label>`;
        case 'rich': return `<label>${f.label} <span class="hint">insert:</span> ${Object.keys(RICH_TEMPLATES).map((k) => `<button class="btn xs" data-rich="${k}">${k}</button>`).join(' ')}${v ? ' <button class="btn xs danger" data-rich="">clear</button>' : ''}<textarea class="code" style="min-height:${v ? 150 : 40}px" ${at} placeholder="{ &quot;type&quot;: &quot;buttons&quot;, … }">${esc(v ? JSON.stringify(v, null, 2) : '')}</textarea></label>`;
        case 'bool': return `<label class="chk"><input type="checkbox" ${at} ${v ? 'checked' : ''}>${f.label}</label>`;
        case 'agent': return `<label>${f.label}<select ${at}>${opt(agents, v)}</select></label>`;
        case 'flow': return `<label>${f.label}<select ${at}>${opt(flows.filter((x) => x.id !== flow.id || f.k === 'flowId'), v)}</select></label>`;
        case 'edge': return `<label>${f.label}<select ${at}>${edgeOptions(v)}</select></label>`;
        case 'stores': return `<div class="fld"><b class="small">${f.label}</b><div class="chips">${stores.map((s) => `<label class="chip"><input type="checkbox" data-store="${esc(s.id)}" ${(v || []).includes(s.id) ? 'checked' : ''}>${esc(s.name)}</label>`).join('') || '<span class="muted small">No knowledge stores</span>'}</div></div>`;
        case 'routes': return `<div class="fld"><b class="small">Routes</b> <span class="muted small">label · examples · go to</span>${(v || []).map((r, i) => `<div class="route-row"><input data-li="routes" data-i="${i}" data-rk="label" value="${esc(r.label)}" placeholder="label"><input data-li="routes" data-i="${i}" data-rk="examples" value="${esc(r.examples || '')}" placeholder="examples"><select data-li="routes" data-i="${i}" data-rk="next">${edgeOptions(r.next)}</select><button class="btn xs danger" data-del-li="routes" data-i="${i}">×</button></div>`).join('')}<button class="btn xs" data-add-li="routes">+ route</button></div>`;
        case 'cases': return `<div class="fld"><b class="small">Cases</b> <span class="muted small">value · go to</span>${(v || []).map((r, i) => `<div class="route-row two"><input data-li="cases" data-i="${i}" data-rk="value" value="${esc(r.value)}" placeholder="value (e.g. intent name)"><select data-li="cases" data-i="${i}" data-rk="next">${edgeOptions(r.next)}</select><button class="btn xs danger" data-del-li="cases" data-i="${i}">×</button></div>`).join('')}<button class="btn xs" data-add-li="cases">+ case</button>${f.k === 'cases' && flow.intents.length ? `<button class="btn xs" data-cases-from-intents>+ all intents</button>` : ''}</div>`;
        default: return `<label>${f.label}<input ${at} value="${esc(v ?? '')}"></label>`;
      }
    }
    function renderPanel() {
      const n = byId(selected);
      if (!n) { $('#panel').innerHTML = `<div class="empty small">Select a node to edit it.<br><br>Click <b>+</b> under a node to insert a new one.</div>`; return; }
      const m = meta(n.type);
      $('#panel').innerHTML = `<div class="np-hd" style="border-color:${m.color}"><span class="np-ic" style="background:${m.color}">${m.icon}</span><div style="flex:1"><div class="np-ty" style="color:${m.color}">${m.title}</div><input id="np_label" value="${esc(n.label || '')}" placeholder="Label"></div><button class="btn xs" id="np_close">×</button></div>
        <div class="np-body">
          ${(NODE_SCHEMA[n.type] || []).map((f) => fieldHtml(n, f)).join('')}
          ${(NODE_EDGES[n.type] || []).length ? `<div class="np-sec">Connections</div>${NODE_EDGES[n.type].map((e) => `<label>${e === 'next' ? 'Next' : EDGE_LABEL[e]} →<select data-edge="${e}">${edgeOptions(n[e])}</select></label>`).join('')}` : ''}
          <div class="np-sec">Advanced</div>
          <label>Node id <span class="hint">used in Go To / connections</span><input id="np_id" value="${esc(n.id)}"></label>
          <div class="row"><button class="btn sm" id="np_start" ${flow.startNodeId === n.id ? 'disabled' : ''}>★ Set as start</button><button class="btn sm" id="np_dup">Duplicate</button><button class="btn sm danger" id="np_del">Delete</button></div>
        </div>`;
      const P = $('#panel');
      const refresh = () => { mark(); drawGraph(); };
      $('#np_close').onclick = () => { selected = null; drawGraph(); renderPanel(); };
      $('#np_label').oninput = (e) => { n.label = e.target.value; refresh(); };
      $$('[data-k]', P).forEach((el) => (el.onchange = () => {
        const t = el.dataset.t; let v = el.type === 'checkbox' ? el.checked : el.value;
        if (t === 'csv') v = v.split(',').map((s) => s.trim()).filter(Boolean);
        if (t === 'number') v = v === '' ? undefined : Number(v);
        if (t === 'json' || t === 'rich') { try { v = v.trim() ? JSON.parse(v) : undefined; } catch { return toast('Invalid JSON', true); } }
        n.config[el.dataset.k] = v; refresh();
        if (el.dataset.k === 'type') renderPanel();
      }));
      $$('[data-rich]', P).forEach((b) => (b.onclick = () => { n.config.richMedia = b.dataset.rich ? JSON.parse(JSON.stringify(RICH_TEMPLATES[b.dataset.rich])) : undefined; refresh(); renderPanel(); }));
      $$('[data-store]', P).forEach((el) => (el.onchange = () => { n.config.storeIds = $$('[data-store]:checked', P).map((x) => x.dataset.store); refresh(); }));
      $$('[data-edge]', P).forEach((el) => (el.onchange = () => { n[el.dataset.edge] = el.value || undefined; refresh(); }));
      $$('[data-li]', P).forEach((el) => (el.onchange = () => { n.config[el.dataset.li][el.dataset.i][el.dataset.rk] = el.value; refresh(); }));
      $$('[data-add-li]', P).forEach((b) => (b.onclick = () => { (n.config[b.dataset.addLi] ||= []).push(b.dataset.addLi === 'routes' ? { label: 'new_intent', examples: '', next: '' } : { value: '', next: '' }); refresh(); renderPanel(); }));
      $$('[data-del-li]', P).forEach((b) => (b.onclick = () => { n.config[b.dataset.delLi].splice(Number(b.dataset.i), 1); refresh(); renderPanel(); }));
      $('[data-cases-from-intents]', P) && ($('[data-cases-from-intents]', P).onclick = () => { const have = new Set((n.config.cases || []).map((c) => c.value)); for (const it of flow.intents) if (!have.has(it.name)) (n.config.cases ||= []).push({ value: it.name, next: '' }); refresh(); renderPanel(); });
      $('#np_start').onclick = () => { flow.startNodeId = n.id; refresh(); renderPanel(); };
      $('#np_dup').onclick = () => { let i = 1; while (byId(`${n.id}_${i}`)) i++; const c = JSON.parse(JSON.stringify(n)); c.id = `${n.id}_${i}`; c.label = `${n.label || n.id} (copy)`; delete c.next; nodes.push(c); selected = c.id; refresh(); renderPanel(); };
      $('#np_del').onclick = () => {
        if (!confirm('Delete this node?')) return;
        const nid = n.id; const nextOf = n.next;
        nodes = nodes.filter((x) => x.id !== nid);
        for (const x of nodes) {
          for (const e of ['next', 'nextTrue', 'nextFalse', 'nextError', 'nextEscalation', 'nextNotFound']) if (x[e] === nid) x[e] = e === 'next' && nextOf ? nextOf : undefined;
          for (const k of ['fallback', 'default']) if (x.config?.[k] === nid) delete x.config[k];
          for (const r of [...(x.config?.routes || []), ...(x.config?.cases || [])]) if (r.next === nid) r.next = '';
        }
        if (flow.startNodeId === nid) flow.startNodeId = nodes[0]?.id;
        selected = null; refresh(); renderPanel();
      };
      $('#np_id').onchange = (e) => {
        const old = n.id, nu = e.target.value.trim().replace(/[^\w-]/g, '_');
        if (!nu || byId(nu)) { toast('Id must be unique', true); e.target.value = old; return; }
        for (const x of nodes) {
          if (x.id === old) x.id = nu;
          for (const k of ['next', 'nextTrue', 'nextFalse', 'nextError', 'nextEscalation', 'nextNotFound']) if (x[k] === old) x[k] = nu;
          for (const k of ['fallback', 'default']) if (x.config?.[k] === old) x.config[k] = nu;
          for (const r of [...(x.config?.routes || []), ...(x.config?.cases || [])]) if (r.next === old) r.next = nu;
        }
        if (flow.startNodeId === old) flow.startNodeId = nu;
        selected = nu; refresh(); renderPanel();
      };
    }

    // ---------- NLU tab ----------
    function renderNlu() {
      $('#tabBody').innerHTML = `<div class="grid" style="grid-template-columns:1fr 360px">
        <div class="card"><div class="row"><h2 style="flex:1;margin:0">Intents</h2><button class="btn sm" id="addIntent">+ Intent</button></div>
          <p class="muted small">Each user message is matched against these intents. Use <code>{{input.intent}}</code> in a Lookup or If node, or a Question of type <i>intent</i>.</p>
          <div id="intents">${flow.intents.map((it, i) => `<div class="intent"><div class="row"><input data-in="${i}" data-ik="name" value="${esc(it.name)}" placeholder="intent_name" style="font-weight:600"><button class="btn xs danger" data-del-in="${i}">×</button></div>
            <label class="small">Example sentences (one per line)<textarea data-in="${i}" data-ik="examples" style="min-height:90px">${esc((it.examples || []).join('\n'))}</textarea></label></div>`).join('') || '<p class="muted">No intents yet.</p>'}</div></div>
        <div>
          <div class="card"><h2>Try it</h2><div class="row"><input id="nluText" placeholder="e.g. book brakes for my Honda next friday"><button class="btn" id="nluTry">Test</button></div><pre class="code small" id="nluOut">Save first, then test.</pre></div>
          <div class="card"><h2>Settings</h2>
            <label>Mode<select id="nluMode"><option value="lexical" ${flow.nlu.mode !== 'llm' ? 'selected' : ''}>Lexical (fast, offline)</option><option value="llm" ${flow.nlu.mode === 'llm' ? 'selected' : ''}>LLM classifier</option></select></label>
            <label>LLM from agent (LLM mode)<select id="nluAgent">${opt(agents, flow.nlu.agentId)}</select></label>
            <label>Score threshold (lexical)<input id="nluTh" type="number" step="0.05" min="0" max="1" value="${flow.nlu.threshold ?? 0.4}"></label></div>
          <div class="card"><h2>Lexicons</h2><p class="muted small">Custom slots available as <code>{{input.slots.NAME}}</code>. System slots: ${META.systemSlots.join(', ')}.</p>
            <div class="chips">${lexicons.map((l) => `<label class="chip"><input type="checkbox" data-lex="${esc(l.id)}" ${flow.lexiconIds.includes(l.id) ? 'checked' : ''}>${esc(l.name)}</label>`).join('') || '<span class="muted small">None — create one under Lexicons.</span>'}</div></div>
        </div></div>`;
      $$('[data-in]').forEach((el) => (el.onchange = () => { const it = flow.intents[el.dataset.in]; it[el.dataset.ik] = el.dataset.ik === 'examples' ? el.value.split('\n').map((s) => s.trim()).filter(Boolean) : el.value.trim().replace(/\s+/g, '_'); mark(); }));
      $$('[data-del-in]').forEach((b) => (b.onclick = () => { flow.intents.splice(Number(b.dataset.delIn), 1); mark(); renderNlu(); }));
      $('#addIntent').onclick = () => { flow.intents.push({ name: `intent_${flow.intents.length + 1}`, examples: [] }); mark(); renderNlu(); };
      $$('[data-lex]').forEach((el) => (el.onchange = () => { flow.lexiconIds = $$('[data-lex]:checked').map((x) => x.dataset.lex); mark(); }));
      $('#nluMode').onchange = (e) => { flow.nlu.mode = e.target.value; mark(); };
      $('#nluAgent').onchange = (e) => { flow.nlu.agentId = e.target.value || undefined; mark(); };
      $('#nluTh').onchange = (e) => { flow.nlu.threshold = Number(e.target.value); mark(); };
      const tryIt = safe(async () => { if (dirty) await save(); const r = await api('POST', `/flows/${id}/nlu`, { text: $('#nluText').value }); $('#nluOut').textContent = JSON.stringify(r, null, 2); });
      $('#nluTry').onclick = tryIt; $('#nluText').onkeydown = (e) => { if (e.key === 'Enter') tryIt(); };
    }

    // ---------- Settings tab ----------
    function renderSettings() {
      $('#tabBody').innerHTML = `<div class="card" style="max-width:720px"><h2>Flow settings</h2>
        <label>Name<input id="fs_name" value="${esc(flow.name)}"></label>
        <label>Description<textarea id="fs_desc">${esc(flow.description || '')}</textarea></label>
        <label>Start node<select id="fs_start">${nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === flow.startNodeId ? 'selected' : ''}>${esc(n.label || n.id)}</option>`).join('')}</select></label>
        <label>Nodes (JSON) <span class="hint">advanced: copy/paste nodes between flows</span><textarea id="fs_json" class="code" style="min-height:220px">${esc(JSON.stringify(nodes, null, 2))}</textarea></label>
        <div class="row"><button class="btn" id="fs_apply">Apply JSON</button><span class="sp"></span><button class="btn danger" id="fs_del">Delete flow</button></div></div>`;
      $('#fs_name').onchange = (e) => { flow.name = e.target.value; $('#fTitle').textContent = flow.name; mark(); };
      $('#fs_desc').onchange = (e) => { flow.description = e.target.value; mark(); };
      $('#fs_start').onchange = (e) => { flow.startNodeId = e.target.value; mark(); };
      $('#fs_apply').onclick = () => { try { const v = JSON.parse($('#fs_json').value); if (!Array.isArray(v)) throw 0; nodes = v; selected = null; mark(); toast('Nodes replaced — remember to Save'); } catch { toast('Invalid JSON array', true); } };
      $('#fs_del').onclick = safe(async () => { if (!confirm('Delete this flow?')) return; dirty = false; await api('DELETE', '/flows/' + id); go('/flows'); });
    }

    const show = () => { $$('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab)); ({ chart: renderChart, nlu: renderNlu, settings: renderSettings })[tab](); };
    $$('[data-tab]').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; show(); }));
    show();

    const save = async () => { await api('PUT', '/flows/' + id, { name: flow.name, description: flow.description, startNodeId: flow.startNodeId, nodes, intents: flow.intents, lexiconIds: flow.lexiconIds, nlu: flow.nlu }); dirty = false; $('#save').textContent = 'Save'; toast('Flow saved'); };
    $('#save').onclick = safe(save);
    $('#test').onclick = safe(async () => { await save(); openPlayground({ type: 'flow', id }); });
    const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    cleanup = () => { window.removeEventListener('beforeunload', beforeUnload); $('#typeMenu')?.remove(); };
  }

  // ---------------- lexicons ----------------
  VIEWS.lexicons = async (id) => {
    const lexs = await api('GET', '/lexicons');
    const cur = lexs.find((l) => l.id === id) || lexs[0];
    view().innerHTML = `<div class="page-hd"><h1>Lexicons</h1><span class="muted">Keyphrases → custom slots, e.g. "brakes" → SERVICE = Brake inspection</span><span class="sp"></span><button class="btn primary" id="newLex">+ New lexicon</button></div>
      <div class="grid" style="grid-template-columns:240px 1fr"><div class="card inbox-list">${lexs.map((l) => `<div class="item ${l.id === cur?.id ? 'sel' : ''}" data-l="${esc(l.id)}"><b>${esc(l.name)}</b><div class="muted small">${(l.entries || []).length} keyphrases</div></div>`).join('') || '<span class="muted">No lexicons</span>'}</div>
      ${cur ? `<div class="card"><div class="row"><input id="lx_name" value="${esc(cur.name)}" style="font-weight:600"><button class="btn danger sm" id="lx_del">Delete</button><button class="btn primary" id="lx_save">Save</button></div>
        <table style="margin-top:10px"><tr><th>Keyphrase (value)</th><th>Slot</th><th>Synonyms (comma separated)</th><th></th></tr><tbody id="lx_rows">${(cur.entries || []).map((e) => `<tr><td><input class="lx-k" value="${esc(e.keyphrase)}"></td><td><input class="lx-s" value="${esc(e.slot)}" style="text-transform:uppercase"></td><td><input class="lx-y" value="${esc((e.synonyms || []).join(', '))}"></td><td><button class="btn xs danger lx-x">×</button></td></tr>`).join('')}</tbody></table>
        <div class="row" style="margin-top:8px"><button class="btn sm" id="lx_add">+ Keyphrase</button><span class="muted small">Attach the lexicon to a flow in Flow → NLU. Values appear in <code>{{input.slots.SLOT}}</code>.</span></div></div>` : '<div class="card empty">Create a lexicon to detect product names, services, brands…</div>'}</div>`;
    $$('[data-l]').forEach((el) => (el.onclick = () => go('/lexicons/' + el.dataset.l)));
    $('#newLex').onclick = safe(async () => { const name = prompt('Lexicon name'); if (!name) return; const l = await api('POST', '/lexicons', { name, entries: [] }); go('/lexicons/' + l.id); });
    if (!cur) return;
    const bindX = () => $$('.lx-x').forEach((b) => (b.onclick = () => b.closest('tr').remove()));
    bindX();
    $('#lx_add').onclick = () => { $('#lx_rows').insertAdjacentHTML('beforeend', '<tr><td><input class="lx-k"></td><td><input class="lx-s" style="text-transform:uppercase"></td><td><input class="lx-y"></td><td><button class="btn xs danger lx-x">×</button></td></tr>'); bindX(); };
    $('#lx_save').onclick = safe(async () => {
      const entries = $$('#lx_rows tr').map((tr) => ({ keyphrase: $('.lx-k', tr).value.trim(), slot: $('.lx-s', tr).value.trim().toUpperCase().replace(/\s+/g, '_'), synonyms: $('.lx-y', tr).value.split(',').map((s) => s.trim()).filter(Boolean) })).filter((e) => e.keyphrase && e.slot);
      await api('PUT', '/lexicons/' + cur.id, { name: $('#lx_name').value.trim(), entries }); toast('Lexicon saved'); route();
    });
    $('#lx_del').onclick = safe(async () => { if (!confirm('Delete lexicon?')) return; await api('DELETE', '/lexicons/' + cur.id); go('/lexicons'); });
  };

  // ---------------- contact profiles ----------------
  VIEWS.profiles = async (id) => {
    if (id) {
      const p = await api('GET', '/profiles/' + id);
      view().innerHTML = `<div class="page-hd"><a href="#/profiles">← Contact Profiles</a><h1>${esc(p.data.firstName || p.userId)}</h1><span class="sp"></span><button class="btn danger" id="pd">Delete profile</button><button class="btn primary" id="ps">Save</button></div>
        <div class="grid g2"><div class="card"><h2>Profile data</h2><p class="muted small">Available in flows as <code>{{profile.field}}</code>; written by Update Profile nodes and Question nodes ("store in contact profile").</p>
          <textarea id="pdata" class="code" style="min-height:260px">${esc(JSON.stringify(p.data, null, 2))}</textarea>
          <table style="margin-top:10px"><tr><td class="muted">User id</td><td>${esc(p.userId)}</td></tr><tr><td class="muted">Channels</td><td>${esc((p.channels || []).join(', '))}</td></tr><tr><td class="muted">Conversations</td><td>${p.conversations || 0}</td></tr><tr><td class="muted">Last seen</td><td>${fmt(p.lastSeen)}</td></tr></table></div>
        <div class="card"><h2>Conversations</h2><table>${p.conversationList.map((c) => `<tr class="click" data-c="${esc(c.id)}"><td><span class="pill">${esc(c.channel)}</span></td><td><span class="pill ${c.status}">${c.status}</span></td><td class="small">${esc((c.lastMessage?.text || '').slice(0, 60))}</td><td class="muted">${ago(c.updatedAt)}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</table></div></div>`;
      $$('[data-c]').forEach((tr) => (tr.onclick = () => go('/conversations/' + tr.dataset.c)));
      $('#ps').onclick = safe(async () => { let data; try { data = JSON.parse($('#pdata').value); } catch { return toast('Invalid JSON', true); } await api('PUT', '/profiles/' + id, { data }); toast('Profile saved'); });
      $('#pd').onclick = safe(async () => { if (!confirm('Delete this contact profile (GDPR erase)?')) return; await api('DELETE', '/profiles/' + id); go('/profiles'); });
      return;
    }
    const q = sessionStorage.getItem('mcb_prof_q') || '';
    const rows = await api('GET', '/profiles?q=' + encodeURIComponent(q));
    view().innerHTML = `<div class="page-hd"><h1>Contact Profiles</h1><span class="muted">Persistent memory about each user across conversations</span><span class="sp"></span><input id="pq" placeholder="Search…" value="${esc(q)}" style="width:220px;margin:0"></div>
      <div class="card"><table><tr><th>Name</th><th>Email</th><th>Channels</th><th>Data</th><th>Conversations</th><th>Last seen</th></tr>
      ${rows.map((p) => `<tr class="click" data-id="${esc(p.id)}"><td><b>${esc(p.data.firstName || '—')}</b><div class="muted small">${esc(p.userId)}</div></td><td>${esc(p.data.email || '')}</td><td>${esc((p.channels || []).join(', '))}</td><td class="small muted">${esc(Object.keys(p.data).join(', '))}</td><td>${p.conversations || 0}</td><td class="muted">${ago(p.lastSeen)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No profiles yet</td></tr>'}</table></div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/profiles/' + tr.dataset.id)));
    $('#pq').onkeydown = (e) => { if (e.key === 'Enter') { sessionStorage.setItem('mcb_prof_q', e.target.value); route(); } };
  };

  // ---------------- knowledge ----------------
  VIEWS.knowledge = async (id) => {
    const stores = await api('GET', '/knowledgeStores');
    const cur = stores.find((s) => s.id === id) || stores[0];
    const sources = cur ? await api('GET', `/knowledgeStores/${cur.id}/sources`) : [];
    view().innerHTML = `<div class="page-hd"><h1>Knowledge</h1><span class="sp"></span><button class="btn primary" id="newStore">+ New store</button></div>
      <div class="grid" style="grid-template-columns:240px 1fr">
        <div class="card">${stores.map((s) => `<div class="inbox-list"><div class="item ${s.id === cur?.id ? 'sel' : ''}" data-s="${esc(s.id)}"><b>${esc(s.name)}</b><div class="muted small">${esc(s.description || '')}</div></div></div>`).join('') || '<span class="muted">No stores</span>'}</div>
        ${cur ? `<div>
          <div class="card"><div class="row"><h2 style="flex:1;margin:0">${esc(cur.name)}</h2><button class="btn danger sm" id="delStore">Delete store</button></div>
            <table style="margin-top:10px"><tr><th>Source</th><th>Type</th><th>Chunks</th><th>Chars</th><th></th></tr>
            ${sources.map((s) => `<tr><td>${esc(s.title)}${s.url ? `<div class="small"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a></div>` : ''}</td><td><span class="pill">${esc(s.type)}</span></td><td>${s.chunkCount}</td><td>${s.chars}</td><td><button class="btn sm danger" data-delsrc="${esc(s.id)}">×</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No sources yet</td></tr>'}</table></div>
          <div class="grid g2">
            <div class="card"><h2>Add source</h2>
              <label>Title<input id="srcTitle"></label>
              <label>Web page URL <span class="hint">fetched & converted to text</span><input id="srcUrl" placeholder="https://…"></label>
              <label>…or paste text / FAQ / policy<textarea id="srcText" style="min-height:140px"></textarea></label>
              <label>…or upload .txt / .md / .csv / .json<input type="file" id="srcFile" accept=".txt,.md,.csv,.json,.html"></label>
              <button class="btn primary" id="addSrc">Add to store</button></div>
            <div class="card"><h2>Test retrieval</h2><div class="row"><input id="kq" placeholder="Ask something…"><button class="btn" id="ks">Search</button></div><div id="kres" style="margin-top:10px"></div></div>
          </div></div>` : '<div class="card empty">Create a knowledge store to add FAQs, policies and web pages for your AI Agents.</div>'}
      </div>`;
    $$('[data-s]').forEach((el) => (el.onclick = () => go('/knowledge/' + el.dataset.s)));
    $('#newStore').onclick = safe(async () => { const name = prompt('Store name'); if (!name) return; const s = await api('POST', '/knowledgeStores', { name }); go('/knowledge/' + s.id); });
    if (!cur) return;
    $('#delStore').onclick = safe(async () => { if (!confirm('Delete store and its sources?')) return; for (const s of sources) await api('DELETE', '/knowledgeSources/' + s.id); await api('DELETE', '/knowledgeStores/' + cur.id); go('/knowledge'); });
    $$('[data-delsrc]').forEach((b) => (b.onclick = safe(async () => { await api('DELETE', '/knowledgeSources/' + b.dataset.delsrc); route(); })));
    $('#srcFile').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; $('#srcText').value = await f.text(); if (!$('#srcTitle').value) $('#srcTitle').value = f.name; };
    $('#addSrc').onclick = safe(async () => {
      const url = $('#srcUrl').value.trim(), text = $('#srcText').value.trim();
      if (!url && !text) return toast('Provide a URL or text', true);
      await api('POST', `/knowledgeStores/${cur.id}/sources`, { title: $('#srcTitle').value.trim() || undefined, url: url || undefined, text: url ? undefined : text });
      toast('Source added'); route();
    });
    const doSearch = safe(async () => {
      const r = await api('POST', `/knowledgeStores/${cur.id}/search`, { query: $('#kq').value, k: 4 });
      $('#kres').innerHTML = r.map((x) => `<div class="card" style="padding:10px;margin-bottom:8px"><div class="small muted">${esc(x.source)} · score ${x.score}</div>${esc(x.text)}</div>`).join('') || '<p class="muted">No matches</p>';
    });
    $('#ks').onclick = doSearch; $('#kq').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  };

  // ---------------- endpoints ----------------
  const CH_FIELDS = {
    webchat: [['title', 'Header title'], ['color', 'Brand color (#hex)'], ['greeting', 'Greeting note (shown on open)'], ['startMessage', 'Auto-send on open (e.g. "hi" to trigger the flow)'], ['placeholder', 'Input placeholder'], ['logoUrl', 'Logo URL']],
    rest: [],
    webhook: [['callbackUrl', 'Callback URL (replies POSTed here; blank = synchronous)'], ['secret', 'Shared secret (x-webhook-secret header)']],
    telegram: [['telegramBotToken', 'Bot token from @BotFather'], ['secret', 'Webhook secret token (optional)'], ['startText', 'Text sent to bot on /start (default "hi")']],
    whatsapp: [['whatsappToken', 'WhatsApp Cloud API access token'], ['whatsappPhoneNumberId', 'Phone number ID'], ['verifyToken', 'Webhook verify token']],
  };
  VIEWS.endpoints = async (id) => {
    const [eps, flows, agents, snaps] = await Promise.all([api('GET', '/endpoints'), api('GET', '/flows'), api('GET', '/agents'), api('GET', '/snapshots')]);
    const ver = (e) => { const sn = snaps.find((x) => x.id === e.snapshotId); return sn ? `<span class="pill rel">📦 ${esc(sn.name)}</span>` : '<span class="pill draft">✏️ Live draft</span>'; };
    const tName = (t) => t ? (t.type === 'flow' ? '🔀 ' + (flows.find((f) => f.id === t.id)?.name || '?') : '🤖 ' + (agents.find((a) => a.id === t.id)?.name || '?')) : '—';
    const cur = eps.find((e) => e.id === id);
    const targets = (sel) => [...flows.map((f) => ['flow', f]), ...agents.map((a) => ['agent', a])].map(([t, x]) => `<option value="${t}:${esc(x.id)}" ${sel && sel.type === t && sel.id === x.id ? 'selected' : ''}>${t === 'flow' ? 'Flow' : 'AI Agent'}: ${esc(x.name)}</option>`).join('');
    view().innerHTML = `<div class="page-hd"><h1>Endpoints</h1><span class="muted">Deploy flows and AI Agents to channels</span><span class="sp"></span><button class="btn" id="pubEp">🚀 Publish</button><button class="btn primary" id="newEp">+ New endpoint</button></div>
      <div class="card"><table><tr><th>Name</th><th>Channel</th><th>Target</th><th>Version</th><th>Status</th><th></th></tr>
      ${eps.map((e) => `<tr class="click" data-id="${esc(e.id)}"><td><b>${esc(e.name)}</b><div class="muted small">${esc(e.id)}</div></td><td><span class="pill">${esc(e.channel)}</span></td><td>${esc(tName(e.target))}</td><td>${ver(e)}</td><td>${e.enabled === false ? '<span class="pill closed">disabled</span>' : '<span class="pill bot">live</span>'}</td><td>›</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No endpoints</td></tr>'}</table></div>
      <div id="epForm"></div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/endpoints/' + tr.dataset.id)));
    const form = (ep) => {
      const isNew = !ep.id; const ch = ep.channel || 'webchat'; const cfg = ep.config || {};
      const origin = META.publicUrl || location.origin; const base = `${origin}/ep/${ep.id}`;
      const info = {
        webchat: `<p>Paste before &lt;/body&gt; on any website:</p><pre class="code">${esc(`<script src="${origin}/webchat/widget.js" data-endpoint="${ep.id}" async></script>`)}</pre><p><a href="/webchat/demo.html?endpoint=${esc(ep.id)}" target="_blank">Open demo page ↗</a></p>`,
        rest: `<pre class="code">${esc(`curl -X POST ${base}/message \\\n  -H 'content-type: application/json' \\\n  -d '{"userId":"user-1","text":"Hello"}'\n\n# poll for live-agent messages\ncurl ${base}/sessions/user-1/messages?since=2026-01-01T00:00:00Z`)}</pre>`,
        webhook: `<pre class="code">${esc(`POST ${base}/webhook\n{"sessionId":"abc","userId":"u1","text":"Hello"}\n\nReplies → ${cfg.callbackUrl || '(response body)'}\n{"sessionId","role":"bot|liveAgent","text","data","ts"}`)}</pre>`,
        telegram: `<p>Register the webhook (needs a public HTTPS PUBLIC_URL):</p><pre class="code">${esc(`curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=${base}/telegram${cfg.secret ? '&secret_token=' + cfg.secret : ''}"`)}</pre>`,
        whatsapp: `<p>In Meta App → WhatsApp → Configuration set Callback URL and the verify token:</p><pre class="code">${esc(`${base}/whatsapp`)}</pre>`,
      };
      $('#epForm').innerHTML = `<div class="grid g2"><div class="card"><h2>${isNew ? 'New endpoint' : 'Edit endpoint'}</h2>
          <label>Name<input id="e_name" value="${esc(ep.name || '')}"></label>
          <div class="grid g2"><label>Channel<select id="e_ch" ${isNew ? '' : 'disabled'}>${META.channels.map((c) => `<option ${c === ch ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
          <label>Target<select id="e_target">${targets(ep.target)}</select></label></div>
          <div id="e_cfg">${(CH_FIELDS[ch] || []).map(([k, l]) => `<label>${l}<input data-cfg="${k}" value="${esc(cfg[k] || '')}"></label>`).join('')}</div>
          <label>Version <span class="hint">what customers on this endpoint get</span><select id="e_snap"><option value="">✏️ Live draft (changes apply immediately)</option>${snaps.map((sn) => `<option value="${esc(sn.id)}" ${sn.id === ep.snapshotId ? 'selected' : ''}>📦 ${esc(sn.name)} — ${fmt(sn.createdAt)}</option>`).join('')}</select></label>
          <label><input type="checkbox" id="e_en" ${ep.enabled !== false ? 'checked' : ''}>Enabled</label>
          <div class="row"><button class="btn primary" id="e_save">${isNew ? 'Create' : 'Save'}</button>${isNew ? '' : '<button class="btn danger" id="e_del">Delete</button>'}</div></div>
        ${isNew ? '' : `<div class="card"><h2>Integration</h2>${info[ch]}<p class="muted small">Endpoint id: <code>${esc(ep.id)}</code></p></div>`}</div>`;
      if (isNew) $('#e_ch').onchange = () => form({ ...ep, channel: $('#e_ch').value, name: $('#e_name').value });
      $('#e_save').onclick = safe(async () => {
        const [type, tid] = $('#e_target').value.split(':');
        const config = { ...cfg }; $$('[data-cfg]').forEach((i) => (config[i.dataset.cfg] = i.value.trim()));
        const body = { name: $('#e_name').value.trim(), target: { type, id: tid }, config, enabled: $('#e_en').checked, snapshotId: $('#e_snap').value };
        if (isNew) { body.channel = $('#e_ch').value; const r = await api('POST', '/endpoints', body); go('/endpoints/' + r.id); }
        else { await api('PUT', '/endpoints/' + ep.id, body); toast('Saved'); route(); }
      });
      if (!isNew) $('#e_del').onclick = safe(async () => { if (!confirm('Delete endpoint?')) return; await api('DELETE', '/endpoints/' + ep.id); go('/endpoints'); });
    };
    $('#newEp').onclick = () => form({});
    $('#pubEp').onclick = publishDialog;
    if (cur) form(cur);
  };

  // ---------------- transcript helper ----------------
  const btnLabels = (rm) => rm.type === 'buttons' ? rm.buttons || [] : rm.type === 'gallery' ? (rm.items || []).flatMap((i) => (i.buttons || []).map((b) => ({ ...b, title: b.payload || b.title }))) : rm.type === 'list' ? (rm.items || []).filter((i) => i.button).map((i) => ({ ...i.button, title: i.button.payload || i.title })) : [];
  function richHtml(rm, interactive) {
    if (!rm) return '';
    const btn = (b) => b.type === 'url' ? `<a class="rbtn" href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.title)} ↗</a>` : `<button type="button" class="rbtn" ${interactive ? `data-qr="${esc(b.payload || b.title)}"` : 'disabled'}>${esc(b.title)}</button>`;
    if (rm.type === 'gallery') return `<div class="rgal">${(rm.items || []).map((i) => `<div class="rcard"><b>${esc(i.title)}</b><div class="small muted">${esc(i.subtitle || '')}</div>${(i.buttons || []).map(btn).join('')}</div>`).join('')}</div>`;
    if (rm.type === 'list') return `<div class="rlist">${rm.header ? `<b>${esc(rm.header)}</b>` : ''}${(rm.items || []).map((i) => `<div>${esc(i.title)} <span class="small muted">${esc(i.subtitle || '')}</span> ${i.button ? btn(i.button) : ''}</div>`).join('')}</div>`;
    if (rm.type === 'buttons') return `<div class="qrs">${(rm.buttons || []).map(btn).join('')}</div>`;
    if (rm.type === 'image') return `<div class="small muted">🖼 ${esc(rm.alt || rm.url)}</div>`;
    if (rm.type === 'datePicker') return interactive ? `<div class="row" style="margin-top:4px"><input type="date" class="rdate"><button type="button" class="rbtn rdate-ok">${esc(rm.buttonText || 'Select')}</button></div>` : `<div class="small muted">📅 date picker</div>`;
    return '';
  }
  const transcript = (msgs) => msgs.map((m) => `<div class="msg ${esc(m.role)}">${m.role === 'liveAgent' ? `<b class="small">${esc(m.data?.agentName || 'Agent')}: </b>` : ''}${esc(m.text)}${richHtml(m.data?.richMedia, false)}${m.data?.quickReplies ? `<div class="qrs">${m.data.quickReplies.map((q) => `<button disabled>${esc(q)}</button>`).join('')}</div>` : ''}${m.data?.sources ? `<div class="small muted">📚 ${m.data.sources.map((x) => esc(x.title)).join(', ')}</div>` : ''}<div class="meta">${esc(m.role)} · ${new Date(m.ts).toLocaleTimeString()}${m.nlu?.intent ? ` · <span class="pill intent">${esc(m.nlu.intent)} ${m.nlu.score ?? ''}</span>` : ''}${m.nlu?.slots?.length ? ` · slots: ${esc(m.nlu.slots.join(', '))}` : ''}</div></div>`).join('');

  // ---------------- live inbox ----------------
  VIEWS.inbox = async (id) => {
    let rows = await api('GET', '/conversations?status=handover,human');
    let sel = id || rows[0]?.id || null;
    let shownStatus = null;
    const agentName = localStorage.getItem('mcb_agent_name') || ME?.name || 'Agent';
    view().innerHTML = `<div class="page-hd"><h1>Live Inbox</h1><span class="muted">Conversations handed over to human agents</span><span class="sp"></span><label class="row" style="margin:0">Your name<input id="agName" value="${esc(agentName)}" style="width:140px;margin:0"></label></div>
      <div class="inbox"><div class="card inbox-list" id="ilist"></div><div class="card" id="ichat"></div></div>`;
    $('#agName').onchange = (e) => localStorage.setItem('mcb_agent_name', e.target.value);
    const renderList = () => {
      $('#ilist').innerHTML = rows.map((c) => `<div class="item ${c.id === sel ? 'sel' : ''}" data-c="${esc(c.id)}"><div class="row"><b style="flex:1">${esc(c.userId)}</b><span class="pill ${c.status}">${c.status === 'handover' ? 'waiting' : 'active'}</span></div>
        <div class="small muted">${esc(c.channel)} · ${ago(c.updatedAt)}</div><div class="small">${esc((c.lastMessage?.text || '').slice(0, 70))}</div></div>`).join('') || '<div class="empty">🎉 Inbox is empty</div>';
      $$('[data-c]').forEach((el) => (el.onclick = () => { sel = el.dataset.c; renderList(); renderChat(); }));
    };
    const renderChat = safe(async () => {
      if (!sel) { $('#ichat').innerHTML = '<div class="empty">Select a conversation</div>'; return; }
      const c = await api('GET', '/conversations/' + sel);
      shownStatus = c.status;
      $('#ichat').innerHTML = `<div class="row" style="margin-bottom:10px"><div style="flex:1"><b>${esc(c.userId)}</b> <span class="pill ${c.status}">${c.status}</span><div class="small muted">${esc(c.channel)} · started ${fmt(c.createdAt)}${c.handover?.reason ? ' · reason: ' + esc(c.handover.reason) : ''}</div>${c.handover?.summary ? `<div class="small">📝 ${esc(c.handover.summary)}</div>` : ''}</div>
        ${c.status === 'handover' ? '<button class="btn" id="take">Accept</button>' : ''}<button class="btn" id="rel">Return to bot</button><button class="btn danger" id="cls">Close</button></div>
        <div class="transcript" id="tr">${transcript(c.messages)}</div>
        <details style="margin:8px 0"><summary class="small">Context</summary><pre class="code small">${esc(JSON.stringify(c.context, null, 2))}</pre></details>
        <form id="rf" class="pg-form"><input id="rtext" placeholder="Reply as ${esc($('#agName').value)}…" autocomplete="off"><button class="btn primary">Send</button></form>`;
      const tr = $('#tr'); tr.scrollTop = tr.scrollHeight;
      const name = () => $('#agName').value || 'Agent';
      $('#take') && ($('#take').onclick = safe(async () => { await api('POST', `/conversations/${sel}/takeover`, { agentName: name() }); }));
      $('#rel').onclick = safe(async () => { await api('POST', `/conversations/${sel}/release`); rows = rows.filter((r) => r.id !== sel); sel = rows[0]?.id || null; renderList(); renderChat(); });
      $('#cls').onclick = safe(async () => { await api('POST', `/conversations/${sel}/close`); rows = rows.filter((r) => r.id !== sel); sel = rows[0]?.id || null; renderList(); renderChat(); });
      $('#rf').onsubmit = safe(async (e) => { e.preventDefault(); const t = $('#rtext').value.trim(); if (!t) return; $('#rtext').value = ''; await api('POST', `/conversations/${sel}/reply`, { text: t, agentName: name() }); });
      $('#rtext').focus();
    });
    renderList(); renderChat();
    const onEvt = async (type, d) => {
      if (type === 'conversation') { const nu = await api('GET', '/conversations?status=handover,human'); const changed = nu.length !== rows.length; rows = nu; renderList(); if (d.conversation?.id === sel && (changed || d.conversation.status !== shownStatus)) renderChat(); }
      if (type === 'message' && d.conversationId === sel) { const tr = $('#tr'); if (tr) { tr.insertAdjacentHTML('beforeend', transcript([d.message])); tr.scrollTop = tr.scrollHeight; } }
    };
    listeners.add(onEvt); cleanup = () => listeners.delete(onEvt);
  };

  // ---------------- conversations ----------------
  VIEWS.conversations = async (id) => {
    if (id) {
      const c = await api('GET', '/conversations/' + id);
      view().innerHTML = `<div class="page-hd"><a href="#/conversations">← Conversations</a><h1>${esc(c.userId)}</h1><span class="pill ${c.status}">${c.status}</span><span class="sp"></span>
        ${['handover', 'human'].includes(c.status) ? `<a class="btn" href="#/inbox/${esc(c.id)}">Open in inbox</a>` : '<button class="btn" id="take">Take over</button>'}<button class="btn" id="mkTest">🧪 Create test</button><button class="btn danger" id="del">Delete</button></div>
        <div class="grid g2"><div class="card"><h2>Transcript</h2><div class="transcript">${transcript(c.messages)}</div></div>
        <div><div class="card"><h2>Details</h2><table><tr><td class="muted">Channel</td><td>${esc(c.channel)}</td></tr><tr><td class="muted">Endpoint</td><td>${esc(c.endpointId)}</td></tr><tr><td class="muted">Target</td><td>${esc(c.target?.type)}: ${esc(c.target?.id)}</td></tr><tr><td class="muted">Started</td><td>${fmt(c.createdAt)}</td></tr><tr><td class="muted">Handovers</td><td>${c.handoverCount || 0}</td></tr></table></div>
        <div class="card"><h2>Context</h2><pre class="code">${esc(JSON.stringify(c.context, null, 2))}</pre></div>
        <div class="card"><h2>Execution trace</h2><pre class="code">${esc(JSON.stringify(c.trace.slice(-10), null, 2))}</pre></div></div></div>`;
      $('#take') && ($('#take').onclick = safe(async () => { await api('POST', `/conversations/${id}/takeover`, { agentName: localStorage.getItem('mcb_agent_name') || ME?.name || 'Agent' }); go('/inbox/' + id); }));
      $('#del').onclick = safe(async () => { if (!confirm('Delete conversation?')) return; await api('DELETE', '/conversations/' + id); go('/conversations'); });
      $('#mkTest').onclick = safe(async () => { const sim = await api('POST', '/simulations/from-conversation', { conversationId: id }); toast('Test created from this conversation'); go('/simulator/' + sim.id); });
      return;
    }
    const params = new URLSearchParams(sessionStorage.getItem('mcb_conv_filter') || '');
    const rows = await api('GET', '/conversations?' + params.toString());
    view().innerHTML = `<div class="page-hd"><h1>Conversations</h1><span class="sp"></span>
        <select id="fs" style="width:150px;margin:0"><option value="">All statuses</option>${['bot', 'handover', 'human', 'closed'].map((s) => `<option ${params.get('status') === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <select id="fc" style="width:150px;margin:0"><option value="">All channels</option>${[...META.channels, 'playground'].map((s) => `<option ${params.get('channel') === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <input id="fq" placeholder="Search text…" value="${esc(params.get('q') || '')}" style="width:200px;margin:0"></div>
      <div class="card"><table><tr><th>User</th><th>Channel</th><th>Status</th><th>Messages</th><th>Last message</th><th>Updated</th></tr>
      ${rows.map((c) => `<tr class="click" data-id="${esc(c.id)}"><td>${esc(c.userId)}</td><td><span class="pill">${esc(c.channel)}</span></td><td><span class="pill ${c.status}">${c.status}</span></td><td>${c.messageCount}</td><td class="small">${esc((c.lastMessage?.text || '').slice(0, 80))}</td><td class="muted">${ago(c.updatedAt)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No conversations</td></tr>'}</table></div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/conversations/' + tr.dataset.id)));
    const apply = () => { const p = new URLSearchParams(); if ($('#fs').value) p.set('status', $('#fs').value); if ($('#fc').value) p.set('channel', $('#fc').value); if ($('#fq').value) p.set('q', $('#fq').value); sessionStorage.setItem('mcb_conv_filter', p.toString()); route(); };
    $('#fs').onchange = apply; $('#fc').onchange = apply; $('#fq').onkeydown = (e) => { if (e.key === 'Enter') apply(); };
  };

  // ---------------- modal helper ----------------
  function modal(title, bodyHtml, { okText = 'OK', onOk, wide } = {}) {
    $('#modal')?.remove();
    const m = document.createElement('div'); m.id = 'modal'; m.className = 'modal-bg';
    m.innerHTML = `<div class="modal ${wide ? 'wide' : ''}"><div class="modal-hd"><b>${esc(title)}</b><button class="btn xs" data-x>×</button></div><div class="modal-body">${bodyHtml}</div>${onOk ? `<div class="modal-ft"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>${esc(okText)}</button></div>` : ''}</div>`;
    document.body.appendChild(m);
    const close = () => m.remove();
    $$('[data-x]', m).forEach((b) => (b.onclick = close));
    m.onclick = (e) => { if (e.target === m) close(); };
    if (onOk) $('[data-ok]', m).onclick = safe(async () => { if ((await onOk(m)) !== false) close(); });
    return m;
  }
  const publishDialog = safe(async () => {
    const eps = await api('GET', '/endpoints');
    modal('🚀 Publish a release', `<p class="muted small">Takes a snapshot of the current draft (flows, agents, NLU, knowledge) and deploys it to the selected endpoints. Customers keep getting that frozen version while you continue editing.</p>
      <label>Release name<input id="pubName" value="Release ${new Date().toISOString().slice(0, 16).replace('T', ' ')}"></label>
      <label>Notes<input id="pubDesc" placeholder="What changed?"></label>
      <b class="small">Deploy to</b>${eps.map((e) => `<label class="chk"><input type="checkbox" class="pubEp" value="${esc(e.id)}" checked>${esc(e.name)} <span class="pill" style="margin-left:6px">${esc(e.channel)}</span></label>`).join('') || '<p class="muted">No endpoints</p>'}`,
    { okText: 'Publish', onOk: async (m) => {
      const s = await api('POST', '/publish', { name: $('#pubName', m).value, description: $('#pubDesc', m).value, endpointIds: $$('.pubEp:checked', m).map((x) => x.value) });
      toast(`Published "${s.name}" to ${s.deployedTo.length} endpoint(s)`); route();
    } });
  });

  // ---------------- snapshots & releases ----------------
  VIEWS.snapshots = async () => {
    const [snaps, eps] = await Promise.all([api('GET', '/snapshots'), api('GET', '/endpoints')]);
    snaps.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    view().innerHTML = `<div class="page-hd"><h1>Snapshots & Releases</h1><span class="sp"></span>
        <button class="btn" id="exp">⬇ Export</button><label class="btn" style="margin:0">⬆ Import<input type="file" id="imp" accept=".json" class="hidden"></label><button class="btn" id="snap">+ Snapshot</button><button class="btn primary" id="pub">🚀 Publish</button></div>
      <div class="card"><h2>Endpoints</h2><table><tr><th>Endpoint</th><th>Running</th></tr>${eps.map((e) => { const s = snaps.find((x) => x.id === e.snapshotId); return `<tr><td><b>${esc(e.name)}</b> <span class="pill">${esc(e.channel)}</span></td><td>${s ? `<span class="pill rel">📦 ${esc(s.name)}</span>` : '<span class="pill draft">✏️ Live draft</span>'}</td></tr>`; }).join('')}</table>
        <p class="muted small">"Live draft" endpoints change immediately when you save. Endpoints running a release only change when you publish again.</p></div>
      <div class="card"><h2>Snapshots</h2><table><tr><th>Name</th><th>Contents</th><th>Deployed to</th><th>Created</th><th></th></tr>
      ${snaps.map((s) => `<tr><td><b>${esc(s.name)}</b>${s.description ? `<div class="small muted">${esc(s.description)}</div>` : ''}</td><td class="small muted">${Object.entries(s.counts).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(' · ')}</td><td>${s.deployedTo.map((d) => `<span class="pill rel">${esc(d.name)}</span>`).join(' ') || '<span class="muted small">—</span>'}</td><td class="small">${fmt(s.createdAt)}<div class="muted">${esc(s.createdBy || '')}</div></td>
        <td style="text-align:right;white-space:nowrap"><button class="btn sm" data-deploy="${esc(s.id)}">Deploy…</button> <button class="btn sm" data-restore="${esc(s.id)}">Restore to draft</button> <button class="btn sm danger" data-del="${esc(s.id)}">×</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No snapshots yet.</td></tr>'}</table></div>`;
    $('#pub').onclick = publishDialog;
    $('#snap').onclick = safe(async () => { const name = prompt('Snapshot name', `Snapshot ${new Date().toLocaleString()}`); if (name == null) return; await api('POST', '/snapshots', { name }); route(); });
    $$('[data-deploy]').forEach((b) => (b.onclick = () => modal('Deploy snapshot', `<p class="muted small">Choose which endpoints run this snapshot. Unticked endpoints that currently run it switch back to the live draft.</p>${eps.map((e) => `<label class="chk"><input type="checkbox" class="depEp" value="${esc(e.id)}" ${e.snapshotId === b.dataset.deploy ? 'checked' : ''}>${esc(e.name)}</label>`).join('')}`, { okText: 'Deploy', onOk: async (m) => {
      const want = new Set($$('.depEp:checked', m).map((x) => x.value));
      for (const e of eps) {
        if (want.has(e.id) && e.snapshotId !== b.dataset.deploy) await api('PUT', '/endpoints/' + e.id, { snapshotId: b.dataset.deploy });
        if (!want.has(e.id) && e.snapshotId === b.dataset.deploy) await api('PUT', '/endpoints/' + e.id, { snapshotId: '' });
      }
      toast('Deployment updated'); route();
    } })));
    $$('[data-restore]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Replace the current draft (agents, flows, NLU, knowledge, endpoints) with this snapshot? Endpoint deployments are kept.')) return; await api('POST', `/snapshots/${b.dataset.restore}/restore`); toast('Draft restored from snapshot'); })));
    $$('[data-del]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Delete snapshot?')) return; await api('DELETE', '/snapshots/' + b.dataset.del); route(); })));
    $('#exp').onclick = safe(async () => { const d = await api('GET', '/export'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'mychatbot-project.json'; a.click(); });
    $('#imp').onchange = safe(async (e) => { const f = e.target.files[0]; if (!f || !confirm('Import will replace the current project draft. Continue?')) return; await api('POST', '/import', JSON.parse(await f.text())); toast('Project imported'); });
  };

  // ---------------- simulator ----------------
  const statusPill = (s) => s ? `<span class="pill sim-${esc(s)}">${{ passed: '✓ passed', failed: '✗ failed', error: '⚠ error' }[s] || esc(s)}</span>` : '<span class="pill">not run</span>';
  function runHtml(run) {
    return `<div class="row" style="margin-bottom:8px">${statusPill(run.status)}<span class="muted small">${esc(run.reason || '')} · ${fmt(run.finishedAt)} · by ${esc(run.triggeredBy || '')}</span></div>
      ${(run.steps || []).map((st, i) => `<div class="sim-step ${st.assertions?.some((a) => !a.ok) ? 'bad' : ''}"><div class="small muted">Step ${i + 1}${st.intent ? ` · intent <span class="pill intent">${esc(st.intent)}</span>` : ''}${st.status !== 'bot' ? ` · <span class="pill ${esc(st.status)}">${esc(st.status)}</span>` : ''}</div>
        <div class="msg user">${esc(st.user)}</div>${(st.bot || []).map((b) => `<div class="msg bot">${esc(b)}</div>`).join('')}${st.richMedia?.length ? `<div class="small muted">rich media: ${esc(st.richMedia.join(', '))}</div>` : ''}
        ${(st.assertions || []).map((a) => `<div class="assert ${a.ok ? 'ok' : 'no'}">${a.ok ? '✓' : '✗'} ${esc(a.label)}</div>`).join('')}</div>`).join('') || '<p class="muted">No steps ran.</p>'}`;
  }
  VIEWS.simulator = async (id) => {
    if (id) return simEditor(id);
    const sims = await api('GET', '/simulations');
    const ok = sims.filter((s) => s.lastRun?.status === 'passed').length;
    view().innerHTML = `<div class="page-hd"><h1>Simulator</h1><span class="muted">Regression tests for your flows and agents</span><span class="sp"></span><button class="btn" id="newSim">+ New test</button><button class="btn primary" id="runAll">▶ Run all</button></div>
      <div class="grid g3"><div class="card stat"><div class="l">Tests</div><div class="v">${sims.length}</div></div><div class="card stat"><div class="l">Passing</div><div class="v" style="color:var(--ok)">${ok}</div></div><div class="card stat"><div class="l">Failing / error</div><div class="v" style="color:var(--bad)">${sims.filter((s) => s.lastRun && s.lastRun.status !== 'passed').length}</div></div></div>
      <div class="card"><table><tr><th>Test</th><th>Type</th><th>Target</th><th>Last result</th><th></th></tr>
      ${sims.map((s) => `<tr class="click" data-id="${esc(s.id)}"><td><b>${esc(s.name)}</b><div class="small muted">${s.type === 'persona' ? esc(s.mission || '') : `${(s.steps || []).length} steps`}</div></td><td><span class="pill">${s.type === 'persona' ? '🎭 persona' : '📜 script'}</span></td><td class="small">${esc(s.target?.type || '')}</td><td>${statusPill(s.lastRun?.status)}<div class="small muted">${esc(s.lastRun?.reason || '')}</div></td><td><button class="btn sm" data-run="${esc(s.id)}">▶ Run</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No tests yet. Create one, or open a conversation and click "Create test".</td></tr>'}</table></div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = (e) => { if (!e.target.closest('button')) go('/simulator/' + tr.dataset.id); }));
    $$('[data-run]').forEach((b) => (b.onclick = safe(async () => { b.textContent = '…'; const r = await api('POST', `/simulations/${b.dataset.run}/run`); toast(`${r.name}: ${r.status}`, r.status !== 'passed'); route(); })));
    $('#runAll').onclick = safe(async () => { $('#runAll').textContent = 'Running…'; const r = await api('POST', '/simulations/run-all'); toast(`${r.passed}/${r.total} passed${r.failed ? `, ${r.failed} failed` : ''}${r.errors ? `, ${r.errors} errors` : ''}`, r.passed !== r.total); route(); });
    $('#newSim').onclick = safe(async () => {
      const eps = await api('GET', '/endpoints');
      const name = prompt('Test name', 'New test'); if (!name) return;
      const persona = confirm('Persona simulation (an LLM plays the customer)? Cancel = scripted test');
      const s = await api('POST', '/simulations', { name, type: persona ? 'persona' : 'script', target: eps[0] ? { type: 'endpoint', id: eps[0].id } : undefined, steps: persona ? [] : [{ user: 'hi', expect: {} }], maxTurns: 8 });
      go('/simulator/' + s.id);
    });
  };
  async function simEditor(id) {
    const [s, eps, flows, agents, runs] = await Promise.all([api('GET', '/simulations/' + id), api('GET', '/endpoints'), api('GET', '/flows'), api('GET', '/agents'), api('GET', `/simulations/${id}/runs`)]);
    s.steps ||= [];
    const tgt = (t) => [...eps.map((e) => ['endpoint', e, `Endpoint: ${e.name}`]), ...flows.map((f) => ['flow', f, `Flow (draft): ${f.name}`]), ...agents.map((a) => ['agent', a, `AI Agent (draft): ${a.name}`])].map(([ty, x, l]) => `<option value="${ty}:${esc(x.id)}" ${t?.type === ty && t?.id === x.id ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const stepRow = (st, i) => `<tr data-i="${i}"><td class="muted">${i + 1}</td><td><input class="st-user" value="${esc(st.user || '')}" placeholder="user says…"></td>
      <td><input class="st-contains" value="${esc(st.expect?.contains || '')}" placeholder="reply contains"></td><td><input class="st-intent" value="${esc(st.expect?.intent || '')}" placeholder="intent"></td>
      <td><select class="st-rich"><option value=""></option>${['buttons', 'gallery', 'list', 'image', 'datePicker'].map((r) => `<option ${st.expect?.richMedia === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td>
      <td><select class="st-status"><option value=""></option>${['bot', 'handover'].map((r) => `<option ${st.expect?.status === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td>
      <td><input class="st-regex" value="${esc(st.expect?.regex || '')}" placeholder="regex"></td><td><button class="btn xs danger st-del">×</button></td></tr>`;
    view().innerHTML = `<div class="page-hd"><a href="#/simulator">← Simulator</a><input id="s_name" value="${esc(s.name)}" style="max-width:360px;font-weight:600;margin:0"><span class="sp"></span><button class="btn danger" id="s_del">Delete</button><button class="btn" id="s_save">Save</button><button class="btn primary" id="s_run">▶ Save & run</button></div>
      <div class="grid" style="grid-template-columns:1.3fr 1fr">
        <div class="card"><div class="grid g2"><label>Type<select id="s_type"><option value="script" ${s.type !== 'persona' ? 'selected' : ''}>📜 Scripted steps</option><option value="persona" ${s.type === 'persona' ? 'selected' : ''}>🎭 LLM persona</option></select></label>
          <label>Target<select id="s_target">${tgt(s.target)}</select></label></div>
          <div id="s_script" class="${s.type === 'persona' ? 'hidden' : ''}"><h3>Steps <span class="muted small">Every filled expectation must hold for the step to pass</span></h3>
            <div style="overflow-x:auto"><table class="steps"><tr><th>#</th><th>User says</th><th>Reply contains</th><th>Intent</th><th>Rich media</th><th>Status</th><th>Regex</th><th></th></tr><tbody id="s_steps">${s.steps.map(stepRow).join('')}</tbody></table></div>
            <button class="btn sm" id="s_add">+ Step</button></div>
          <div id="s_persona" class="${s.type === 'persona' ? '' : 'hidden'}">
            <label>Persona <span class="hint">who the simulated customer is</span><textarea id="s_p">${esc(s.persona || '')}</textarea></label>
            <label>Mission <span class="hint">what they want to achieve</span><textarea id="s_m">${esc(s.mission || '')}</textarea></label>
            <label>Success criteria <span class="hint">judged by an LLM from the transcript</span><textarea id="s_c">${esc(s.successCriteria || '')}</textarea></label>
            <div class="grid g2"><label>LLM from agent <span class="hint">needs a real provider</span><select id="s_llm"><option value="">— select —</option>${agents.map((a) => `<option value="${esc(a.id)}" ${a.id === s.llmAgentId ? 'selected' : ''}>${esc(a.name)} (${esc(a.llm?.provider || 'mock')})</option>`).join('')}</select></label>
            <label>Max turns<input id="s_turns" type="number" min="1" max="20" value="${s.maxTurns || 8}"></label></div>
            <label>First message (optional)<input id="s_first" value="${esc(s.firstMessage || '')}"></label></div>
        </div>
        <div><div class="card" id="s_result"><h2>Last run</h2><p class="muted">Not run yet.</p></div>
          <div class="card"><h2>History</h2><table>${runs.map((r) => `<tr class="click" data-run="${esc(r.id)}"><td>${statusPill(r.status)}</td><td class="small">${esc(r.reason || '')}</td><td class="muted small">${ago(r.finishedAt)}</td></tr>`).join('') || '<tr><td class="muted">No runs</td></tr>'}</table></div></div>
      </div>`;
    const showRun = safe(async (rid) => { const r = await api('GET', '/simulationRuns/' + rid); $('#s_result').innerHTML = `<h2>Run result</h2>${runHtml(r)}`; });
    if (runs[0]) showRun(runs[0].id);
    $$('[data-run]').forEach((tr) => (tr.onclick = () => showRun(tr.dataset.run)));
    const bindDel = () => $$('.st-del').forEach((b) => (b.onclick = () => b.closest('tr').remove()));
    bindDel();
    $('#s_add').onclick = () => { $('#s_steps').insertAdjacentHTML('beforeend', stepRow({}, $$('#s_steps tr').length)); bindDel(); };
    $('#s_type').onchange = (e) => { $('#s_script').classList.toggle('hidden', e.target.value === 'persona'); $('#s_persona').classList.toggle('hidden', e.target.value !== 'persona'); };
    const collect = () => {
      const [ty, tid] = $('#s_target').value.split(':');
      const steps = $$('#s_steps tr').map((tr) => {
        const expect = {}; const v = (c) => $(c, tr).value.trim();
        if (v('.st-contains')) expect.contains = v('.st-contains'); if (v('.st-intent')) expect.intent = v('.st-intent');
        if (v('.st-rich')) expect.richMedia = v('.st-rich'); if (v('.st-status')) expect.status = v('.st-status'); if (v('.st-regex')) expect.regex = v('.st-regex');
        return { user: v('.st-user'), expect };
      }).filter((x) => x.user);
      return { name: $('#s_name').value.trim(), type: $('#s_type').value, target: { type: ty, id: tid }, steps, persona: $('#s_p').value, mission: $('#s_m').value, successCriteria: $('#s_c').value, llmAgentId: $('#s_llm').value || undefined, maxTurns: Number($('#s_turns').value) || 8, firstMessage: $('#s_first').value };
    };
    $('#s_save').onclick = safe(async () => { await api('PUT', '/simulations/' + id, collect()); toast('Saved'); });
    $('#s_run').onclick = safe(async () => { await api('PUT', '/simulations/' + id, collect()); $('#s_result').innerHTML = '<h2>Running…</h2>'; const r = await api('POST', `/simulations/${id}/run`); $('#s_result').innerHTML = `<h2>Run result</h2>${runHtml(r)}`; });
    $('#s_del').onclick = safe(async () => { if (!confirm('Delete this test?')) return; await api('DELETE', '/simulations/' + id); go('/simulator'); });
  }

  // ---------------- insights ----------------
  VIEWS.insights = async (flowId) => {
    const days = Number(sessionStorage.getItem('mcb_ins_days') || 14);
    const [a, flows, un] = await Promise.all([api('GET', `/analytics?days=${days}`), api('GET', '/flows'), api('GET', `/insights/unrecognized?days=${days}`)]);
    const flow = flows.find((f) => f.id === flowId) || flows[0];
    const fi = flow ? await api('GET', `/insights/flows/${flow.id}?days=${days}`) : null;
    const allIntents = [...new Set(flows.flatMap((f) => (f.intents || []).map((i) => i.name)))];
    const rows = flow ? (flow.nodes || []).map((n) => ({ n, ...fi.nodes[n.id] })).filter((r) => r.visits).sort((x, y) => y.visits - x.visits) : [];
    view().innerHTML = `<div class="page-hd"><h1>Insights</h1><span class="sp"></span><select id="insDays" style="width:140px;margin:0">${[7, 14, 30, 90].map((d) => `<option value="${d}" ${d === days ? 'selected' : ''}>Last ${d} days</option>`).join('')}</select></div>
      <div class="grid g4">
        <div class="card stat"><div class="l">Conversations</div><div class="v">${a.conversations}</div></div>
        <div class="card stat"><div class="l">Goal completion</div><div class="v">${a.goalRate == null ? '—' : a.goalRate + '%'}</div><div class="muted small">conversations reaching a goal</div></div>
        <div class="card stat"><div class="l">NLU recognition</div><div class="v">${a.recognitionRate == null ? '—' : a.recognitionRate + '%'}</div><div class="muted small">messages matched to an intent</div></div>
        <div class="card stat"><div class="l">Containment</div><div class="v">${a.containmentRate == null ? '—' : a.containmentRate + '%'}</div><div class="muted small">no human needed</div></div>
      </div>
      <div class="grid g2">
        <div class="card"><div class="row"><h2 style="flex:1;margin:0">Flow paths</h2><select id="insFlow" style="width:220px">${flows.map((f) => `<option value="${esc(f.id)}" ${f.id === flow?.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>${flow ? `<a class="btn sm" href="#/flows/${esc(flow.id)}" onclick="sessionStorage.setItem('mcb_overlay','1')">Show on chart</a>` : ''}</div>
          ${fi ? `<p class="muted small">${fi.conversations} conversations entered this flow · ${fi.withGoal} reached a goal. Drop-off = customer stopped answering at that step (idle 10 min, no goal).</p>
          <table><tr><th>Node</th><th>Reached</th><th></th><th>Drop-offs</th></tr>${rows.map((r) => `<tr><td><span style="color:${meta(r.n.type).color}">${esc(meta(r.n.type).icon)}</span> ${esc(r.n.label || r.n.id)}</td><td>${r.visits}</td><td style="width:35%"><div class="track"><div class="fill" style="width:${fi.conversations ? (r.visits / fi.conversations) * 100 : 0}%"></div></div></td><td>${r.dropOffs ? `<span class="pill handover">${r.dropOffs}</span>` : '<span class="muted">0</span>'}</td></tr>`).join('') || '<tr><td class="muted">No traffic yet</td></tr>'}</table>` : '<p class="muted">No flows</p>'}</div>
        <div class="card"><h2>Intent trainer <span class="muted small">messages the NLU did not understand</span></h2>
          <table>${un.map((u, i) => `<tr><td><b>${esc(u.text)}</b><div class="small muted">${u.count}× · ${ago(u.lastTs)} · score ${u.score ?? 0}</div></td>
            <td style="width:200px"><input list="intentList" class="tr-int" data-i="${i}" placeholder="assign intent…"></td><td style="white-space:nowrap"><button class="btn xs" data-train="${i}">Add</button> <button class="btn xs" data-ign="${i}">Ignore</button></td></tr>`).join('') || '<tr><td class="muted">🎉 Nothing unrecognized</td></tr>'}</table>
          <datalist id="intentList">${allIntents.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></div>
      </div>
      <div class="grid g2"><div class="card"><h2>Goals reached</h2>${Object.entries(a.goals || {}).map(([k, v]) => `<div class="hbar"><div class="lbl">${esc(k)}</div><div class="track"><div class="fill" style="width:${a.conversations ? (v / a.conversations) * 100 : 0}%"></div></div><div class="n">${v}</div></div>`).join('') || '<p class="muted">No goals reached yet. Add Goal nodes to your flows.</p>'}</div>
        <div class="card"><h2>Top intents</h2>${Object.entries(a.intents || {}).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<div class="hbar"><div class="lbl">${esc(k)}</div><div class="track"><div class="fill" style="width:${(v / Math.max(...Object.values(a.intents))) * 100}%"></div></div><div class="n">${v}</div></div>`).join('') || '<p class="muted">No data</p>'}</div></div>`;
    $('#insDays').onchange = (e) => { sessionStorage.setItem('mcb_ins_days', e.target.value); route(); };
    $('#insFlow') && ($('#insFlow').onchange = (e) => go('/insights/' + e.target.value));
    $$('[data-train]').forEach((b) => (b.onclick = safe(async () => {
      const u = un[b.dataset.train]; const intent = $(`.tr-int[data-i="${b.dataset.train}"]`).value.trim();
      if (!intent) return toast('Type or pick an intent', true);
      await api('POST', `/flows/${u.flowId}/intents/${encodeURIComponent(intent)}/examples`, { text: u.text });
      await api('POST', '/insights/unrecognized/ignore', { text: u.text });
      toast(`Added to ${intent}`); route();
    })));
    $$('[data-ign]').forEach((b) => (b.onclick = safe(async () => { await api('POST', '/insights/unrecognized/ignore', { text: un[b.dataset.ign].text }); route(); })));
  };

  // ---------------- users & audit (admin) ----------------
  VIEWS.users = async () => {
    const [users, audit] = await Promise.all([api('GET', '/users'), api('GET', '/audit?limit=100')]);
    view().innerHTML = `<div class="page-hd"><h1>Users & Audit</h1><span class="sp"></span><button class="btn primary" id="newUser">+ Invite user</button></div>
      <div class="card"><table><tr><th>User</th><th>Role</th><th>Status</th><th>Last login</th><th></th></tr>
      ${users.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="small muted">${esc(u.email)}</div></td><td><select data-role-of="${esc(u.id)}" style="width:130px;margin:0">${META.roles.map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select></td>
        <td>${u.disabled ? '<span class="pill closed">disabled</span>' : '<span class="pill bot">active</span>'}</td><td class="muted small">${u.lastLogin ? ago(u.lastLogin) : 'never'}</td>
        <td style="text-align:right;white-space:nowrap"><button class="btn xs" data-pw="${esc(u.id)}">Reset password</button> <button class="btn xs" data-dis="${esc(u.id)}" data-v="${u.disabled ? '' : '1'}">${u.disabled ? 'Enable' : 'Disable'}</button> ${u.id === ME.id ? '' : `<button class="btn xs danger" data-deluser="${esc(u.id)}">×</button>`}</td></tr>`).join('')}</table>
        <div class="grid g4" style="margin-top:12px">${META.roles.map((r) => `<div class="small"><span class="role ${r}">${r}</span> ${esc(META.roleInfo[r])}</div>`).join('')}</div></div>
      <div class="card"><h2>Audit log <span class="muted small">last 100 changes</span></h2><table><tr><th>When</th><th>Who</th><th>Action</th><th>Project</th></tr>
      ${audit.map((x) => `<tr><td class="small">${fmt(x.ts)}</td><td>${esc(x.userName)} <span class="role ${esc(x.role)}">${esc(x.role)}</span></td><td class="small"><code>${esc(x.method)} ${esc(x.path)}</code>${x.summary ? ` · ${esc(x.summary)}` : ''}</td><td class="small muted">${esc(PROJECTS.find((p) => p.id === x.projectId)?.name || '')}</td></tr>`).join('') || '<tr><td class="muted">No changes yet</td></tr>'}</table></div>`;
    $('#newUser').onclick = () => modal('Invite user', `<label>Name<input id="nu_name"></label><label>Email<input id="nu_email" type="email"></label><label>Role<select id="nu_role">${META.roles.map((r) => `<option ${r === 'builder' ? 'selected' : ''}>${r}</option>`).join('')}</select></label><label>Initial password <span class="hint">min 8 characters</span><input id="nu_pw" type="text" value="${Math.random().toString(36).slice(2, 8)}${Math.random().toString(36).slice(2, 8)}"></label>`, { okText: 'Create', onOk: async (m) => {
      await api('POST', '/users', { name: $('#nu_name', m).value, email: $('#nu_email', m).value, role: $('#nu_role', m).value, password: $('#nu_pw', m).value });
      toast('User created — share the password with them'); route();
    } });
    $$('[data-role-of]').forEach((s) => (s.onchange = safe(async () => { await api('PUT', '/users/' + s.dataset.roleOf, { role: s.value }); toast('Role updated (user must sign in again)'); route(); })));
    $$('[data-pw]').forEach((b) => (b.onclick = safe(async () => { const pw = prompt('New password (min 8 characters)'); if (!pw) return; await api('PUT', '/users/' + b.dataset.pw, { password: pw }); toast('Password reset'); })));
    $$('[data-dis]').forEach((b) => (b.onclick = safe(async () => { await api('PUT', '/users/' + b.dataset.dis, { disabled: !!b.dataset.v }); route(); })));
    $$('[data-deluser]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Delete user?')) return; await api('DELETE', '/users/' + b.dataset.deluser); route(); })));
  };

  // ---------------- projects (admin) ----------------
  VIEWS.projects = async () => {
    PROJECTS = await api('GET', '/projects');
    view().innerHTML = `<div class="page-hd"><h1>Projects</h1><span class="muted">Separate bots/brands, each with its own agents, flows, endpoints, data and analytics</span><span class="sp"></span><button class="btn primary" id="newProj">+ New project</button></div>
      <div class="card"><table><tr><th>Project</th><th>Contents</th><th>Created</th><th></th></tr>
      ${PROJECTS.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.id === PROJECT ? ' <span class="pill bot">current</span>' : ''}<div class="small muted">${esc(p.description || '')}</div></td><td class="small muted">${Object.entries(p.counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</td><td class="small">${fmt(p.createdAt)}</td>
        <td style="text-align:right;white-space:nowrap"><button class="btn xs" data-open="${esc(p.id)}">Open</button> <button class="btn xs" data-ren="${esc(p.id)}">Rename</button> <button class="btn xs danger" data-delp="${esc(p.id)}">Delete</button></td></tr>`).join('')}</table></div>`;
    const open = async (pid) => { PROJECT = pid; localStorage.setItem('mcb_project', pid); await boot(); go('/dashboard'); };
    $('#newProj').onclick = () => modal('New project', `<label>Name<input id="np_name"></label><label>Description<input id="np_desc"></label><label>Start from<select id="np_tpl"><option value="empty">Empty project</option><option value="demo">AutoCare demo</option></select></label>`, { okText: 'Create', onOk: async (m) => { const p = await api('POST', '/projects', { name: $('#np_name', m).value, description: $('#np_desc', m).value, template: $('#np_tpl', m).value }); await open(p.id); } });
    $$('[data-open]').forEach((b) => (b.onclick = safe(() => open(b.dataset.open))));
    $$('[data-ren]').forEach((b) => (b.onclick = safe(async () => { const p = PROJECTS.find((x) => x.id === b.dataset.ren); const name = prompt('Project name', p.name); if (!name) return; await api('PUT', '/projects/' + p.id, { name }); await boot(); go('/projects'); })));
    $$('[data-delp]').forEach((b) => (b.onclick = safe(async () => { const p = PROJECTS.find((x) => x.id === b.dataset.delp); if (prompt(`Type the project name to delete it and ALL its data:\n${p.name}`) !== p.name) return; await api('DELETE', '/projects/' + p.id); if (PROJECT === p.id) PROJECT = ''; await boot(); go('/projects'); })));
  };

  // ---------------- playground ----------------
  let pgSession = 's' + Date.now();
  async function fillTargets(sel) {
    const [flows, agents] = await Promise.all([api('GET', '/flows'), api('GET', '/agents')]);
    $('#pgTarget').innerHTML = [...flows.map((f) => `<option value="flow:${esc(f.id)}">Flow: ${esc(f.name)}</option>`), ...agents.map((a) => `<option value="agent:${esc(a.id)}">AI Agent: ${esc(a.name)}</option>`)].join('');
    if (sel) $('#pgTarget').value = `${sel.type}:${sel.id}`;
  }
  const pgAdd = (role, text, data) => {
    const log = $('#pgLog');
    log.insertAdjacentHTML('beforeend', `<div class="msg ${role}">${esc(text)}${richHtml(data?.richMedia, true)}${data?.quickReplies ? `<div class="qrs">${data.quickReplies.map((q) => `<button type="button" data-qr="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}${data?.sources ? `<div class="small muted">📚 ${data.sources.map((x) => esc(x.title)).join(', ')}</div>` : ''}</div>`);
    $$('[data-qr]', log).forEach((b) => (b.onclick = () => pgSend(b.dataset.qr)));
    $$('.rdate-ok', log).forEach((b) => (b.onclick = () => { const v = b.previousElementSibling.value; if (v) pgSend(v); }));
    log.scrollTop = log.scrollHeight;
  };
  const pgSend = safe(async (text) => {
    const [type, id] = $('#pgTarget').value.split(':');
    pgAdd('user', text);
    const r = await api('POST', '/playground', { target: { type, id }, sessionId: pgSession, text });
    r.outputs.forEach((o) => pgAdd('bot', o.text, o.data));
    if (r.nlu) $('#pgNlu').textContent = `intent: ${r.nlu.intent || '—'} (${r.nlu.score ?? 0})  slots: ${Object.keys(r.nlu.slots || {}).join(', ') || '—'}`;
    if (r.status !== 'bot') pgAdd('system', `Status: ${r.status} — reply from the Live Inbox`);
    $('#pgCtx').textContent = JSON.stringify(r.context, null, 2);
    $('#pgTrace').textContent = JSON.stringify(r.trace, null, 2);
  });
  const pgReset = safe(async () => {
    const [type, id] = ($('#pgTarget').value || ':').split(':');
    if (type) await api('POST', '/playground', { target: { type, id }, sessionId: pgSession, reset: true });
    pgSession = 's' + Date.now(); $('#pgLog').innerHTML = ''; $('#pgCtx').textContent = '{}'; $('#pgTrace').textContent = '[]';
  });
  async function openPlayground(target) {
    $('#playground').classList.add('open');
    await fillTargets(target);
    if (target) await pgReset();
    $('#pgInput').focus();
  }
  $('#pgOpen').onclick = safe(() => openPlayground());
  $('#pgClose').onclick = () => $('#playground').classList.remove('open');
  $('#pgReset').onclick = pgReset;
  $('#pgTarget').onchange = pgReset;
  $('#pgForm').onsubmit = (e) => { e.preventDefault(); const t = $('#pgInput').value.trim(); if (!t) return; $('#pgInput').value = ''; pgSend(t); };

  // ---------------- start ----------------
  if (TOKEN) boot(); else $('#login').classList.remove('hidden');
})();
