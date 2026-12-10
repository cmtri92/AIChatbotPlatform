/* MyChatBot management console — vanilla JS SPA, no build step. */
(function () {
  'use strict';
  let TOKEN = localStorage.getItem('mcb_token') || '';
  let META = null;
  let events = null;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (ts) => ts ? new Date(ts).toLocaleString() : '';
  const ago = (ts) => { const s = (Date.now() - new Date(ts)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
  const view = () => $('#view');

  function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), 3000); }

  async function api(method, path, body) {
    const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN }, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { logout(); throw new Error('Session expired'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); console.error(e); } };

  // ---------------- auth ----------------
  function logout() { TOKEN = ''; localStorage.removeItem('mcb_token'); events?.close(); events = null; $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
  $('#loginForm').onsubmit = safe(async (e) => {
    e.preventDefault(); TOKEN = $('#tokenInput').value.trim();
    const r = await fetch('/api/meta', { headers: { authorization: 'Bearer ' + TOKEN } });
    if (!r.ok) { toast('Invalid token', true); return; }
    localStorage.setItem('mcb_token', TOKEN); boot();
  });
  $('#logout').onclick = logout;

  async function boot() {
    try { META = await api('GET', '/meta'); } catch { return logout(); }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    connectEvents(); refreshBadge(); route();
  }

  // ---------------- realtime ----------------
  const listeners = new Set();
  function connectEvents() {
    events?.close();
    events = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));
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
      </div>`;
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

  // ---------------- flows ----------------
  const NODE_COLORS = { say: '#2563eb', question: '#7c3aed', condition: '#d97706', setContext: '#64748b', http: '#0891b2', llmRouter: '#db2777', aiAgent: '#059669', handover: '#dc2626', end: '#111827' };
  const F = (k, label, type = 'text', extra = {}) => ({ k, label, type, ...extra });
  const NODE_SCHEMA = {
    say: [F('text', 'Text', 'textarea'), F('quickReplies', 'Quick replies (comma separated)', 'csv')],
    question: [F('text', 'Question', 'textarea'), F('saveTo', 'Save answer to context.'), F('validation', 'Validation', 'select', { options: ['text', 'email', 'number', 'yesno', 'regex'] }), F('pattern', 'Regex pattern (if regex)'), F('reprompt', 'Re-prompt on invalid answer'), F('quickReplies', 'Quick replies (comma separated)', 'csv')],
    condition: [F('left', 'Left (e.g. {{context.x}})'), F('op', 'Operator', 'select', { options: ['==', '!=', '>', '<', '>=', '<=', 'contains', 'exists', 'empty', 'matches'] }), F('right', 'Right')],
    setContext: [F('key', 'Context key'), F('value', 'Value (JSON or text, templates allowed)')],
    http: [F('method', 'Method', 'select', { options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }), F('url', 'URL'), F('headers', 'Headers (JSON)', 'json'), F('body', 'Body (JSON template)', 'textarea'), F('saveTo', 'Save response to context.')],
    llmRouter: [F('routes', 'Routes', 'routes'), F('agentId', 'Use LLM of agent', 'agent'), F('fallback', 'Fallback (no match) →', 'edge')],
    aiAgent: [F('agentId', 'AI Agent', 'agent'), F('intro', 'Intro message (when not using input)'), F('useInput', 'Pass the current user message to the agent', 'bool')],
    handover: [F('text', 'Message to user', 'textarea'), F('queue', 'Queue / reason'), F('summary', 'Summary for human agent (templates allowed)')],
    end: [F('text', 'Closing text', 'textarea'), F('quickReplies', 'Quick replies (comma separated)', 'csv')],
  };
  const NODE_EDGES = { say: ['next'], question: ['next'], condition: ['nextTrue', 'nextFalse'], setContext: ['next'], http: ['next', 'nextError'], llmRouter: [], aiAgent: ['next'], handover: [], end: [] };

  VIEWS.flows = async (id) => {
    if (id) return flowEditor(id);
    const flows = await api('GET', '/flows');
    view().innerHTML = `<div class="page-hd"><h1>Flows</h1><span class="sp"></span><button class="btn primary" id="newFlow">+ New Flow</button></div>
      <div class="card">${flows.length ? `<table><tr><th>Name</th><th>Description</th><th>Nodes</th><th>Updated</th></tr>${flows.map((f) => `<tr class="click" data-id="${esc(f.id)}"><td><b>${esc(f.name)}</b></td><td class="muted">${esc(f.description || '')}</td><td>${(f.nodes || []).length}</td><td class="muted">${ago(f.updatedAt)}</td></tr>`).join('')}</table>` : '<div class="empty">No flows yet</div>'}</div>`;
    $$('tr[data-id]').forEach((tr) => (tr.onclick = () => go('/flows/' + tr.dataset.id)));
    $('#newFlow').onclick = safe(async () => { const name = prompt('Flow name', 'New Flow'); if (!name) return; const f = await api('POST', '/flows', { name, startNodeId: 'start', nodes: [{ id: 'start', type: 'say', label: 'start', config: { text: 'Hello! How can I help?' } }] }); go('/flows/' + f.id); });
  };

  async function flowEditor(id) {
    const [flow, agents] = await Promise.all([api('GET', '/flows/' + id), api('GET', '/agents')]);
    let nodes = flow.nodes || [];
    let selected = null;
    let dirty = false;
    view().innerHTML = `
      <div class="page-hd"><a href="#/flows">← Flows</a><input id="flowName" value="${esc(flow.name)}" style="max-width:300px;font-weight:600;font-size:16px;margin:0">
        <label class="row" style="margin:0">Start<select id="startNode" style="margin:0;width:160px"></select></label><span class="sp"></span>
        <select id="addType" style="width:140px;margin:0">${META.nodeTypes.map((t) => `<option>${t}</option>`).join('')}</select><button class="btn" id="addNode">+ Node</button>
        <button class="btn" id="json">{ } JSON</button><button class="btn" id="test">▶ Test</button><button class="btn danger" id="del">Delete</button><button class="btn primary" id="save">Save</button></div>
      <div class="flow-ed"><div class="node-list" id="nodeList"></div><div class="graph-wrap" id="graph"></div></div>`;

    const edgeOptions = (val) => `<option value="">— none —</option>${nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === val ? 'selected' : ''}>${esc(n.id)} (${n.type})</option>`).join('')}`;
    const agentOptions = (val) => `<option value="">— select —</option>${agents.map((a) => `<option value="${esc(a.id)}" ${a.id === val ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}`;
    const mark = () => { dirty = true; $('#save').textContent = 'Save •'; };

    function fieldHtml(n, f) {
      const v = n.config?.[f.k];
      const attr = `data-node="${esc(n.id)}" data-k="${f.k}" data-t="${f.type}"`;
      switch (f.type) {
        case 'textarea': return `<label>${f.label}<textarea ${attr}>${esc(v ?? '')}</textarea></label>`;
        case 'select': return `<label>${f.label}<select ${attr}>${f.options.map((o) => `<option ${o === (v || f.options[0]) ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
        case 'csv': return `<label>${f.label}<input ${attr} value="${esc((v || []).join(', '))}"></label>`;
        case 'json': return `<label>${f.label}<textarea class="code" ${attr}>${esc(v ? JSON.stringify(v, null, 2) : '')}</textarea></label>`;
        case 'bool': return `<label><input type="checkbox" ${attr} ${v ? 'checked' : ''}>${f.label}</label>`;
        case 'agent': return `<label>${f.label}<select ${attr}>${agentOptions(v)}</select></label>`;
        case 'edge': return `<label>${f.label}<select ${attr}>${edgeOptions(v)}</select></label>`;
        case 'routes': return `<div><b class="small">Routes</b> <span class="muted small">label · example phrases · go to</span>${(v || []).map((r, i) => `<div class="route-row"><input data-route="${i}" data-rk="label" data-node="${esc(n.id)}" value="${esc(r.label)}" placeholder="label"><input data-route="${i}" data-rk="examples" data-node="${esc(n.id)}" value="${esc(r.examples || '')}" placeholder="examples"><select data-route="${i}" data-rk="next" data-node="${esc(n.id)}">${edgeOptions(r.next)}</select><button class="btn sm danger" data-delroute="${i}" data-node="${esc(n.id)}">×</button></div>`).join('')}<button class="btn sm" data-addroute data-node="${esc(n.id)}">+ route</button></div>`;
        default: return `<label>${f.label}<input ${attr} value="${esc(v ?? '')}"></label>`;
      }
    }
    function renderList() {
      $('#startNode').innerHTML = nodes.map((n) => `<option ${n.id === flow.startNodeId ? 'selected' : ''}>${esc(n.id)}</option>`).join('');
      $('#nodeList').innerHTML = nodes.map((n) => `
        <div class="node ${n.id === selected ? 'sel' : ''}" style="--c:${NODE_COLORS[n.type] || '#94a3b8'}" id="card_${esc(n.id)}">
          <div class="node-hd" data-toggle="${esc(n.id)}"><span class="ty">${n.type}</span><span class="id">${esc(n.id)}</span><span class="sp"></span><span class="muted small">${esc(String(n.config?.text || n.config?.url || '').slice(0, 40))}</span></div>
          ${n.id === selected ? `<div class="node-body">
            <div class="grid g2"><label>Node id<input data-rename="${esc(n.id)}" value="${esc(n.id)}"></label><label>Label<input data-label="${esc(n.id)}" value="${esc(n.label || '')}"></label></div>
            ${(NODE_SCHEMA[n.type] || []).map((f) => fieldHtml(n, f)).join('')}
            <div class="grid g2">${(NODE_EDGES[n.type] || []).map((e) => `<label>${e} →<select data-edge="${e}" data-node="${esc(n.id)}">${edgeOptions(n[e])}</select></label>`).join('')}</div>
            <div class="row"><button class="btn sm danger" data-delnode="${esc(n.id)}">Delete node</button></div>
          </div>` : ''}
        </div>`).join('') || '<div class="empty">No nodes</div>';
      bindList();
    }
    function bindList() {
      $$('[data-toggle]').forEach((el) => (el.onclick = () => { selected = selected === el.dataset.toggle ? null : el.dataset.toggle; renderList(); renderGraph(); }));
      $$('[data-k]').forEach((el) => (el.onchange = () => {
        const n = nodes.find((x) => x.id === el.dataset.node); n.config ||= {};
        const t = el.dataset.t; let v = el.type === 'checkbox' ? el.checked : el.value;
        if (t === 'csv') v = v.split(',').map((s) => s.trim()).filter(Boolean);
        if (t === 'json') { try { v = v.trim() ? JSON.parse(v) : undefined; } catch { return toast('Invalid JSON', true); } }
        n.config[el.dataset.k] = v; mark(); renderGraph();
      }));
      $$('[data-edge]').forEach((el) => (el.onchange = () => { const n = nodes.find((x) => x.id === el.dataset.node); n[el.dataset.edge] = el.value || undefined; mark(); renderGraph(); }));
      $$('[data-route]').forEach((el) => (el.onchange = () => { const n = nodes.find((x) => x.id === el.dataset.node); n.config.routes[el.dataset.route][el.dataset.rk] = el.value; mark(); renderGraph(); }));
      $$('[data-addroute]').forEach((el) => (el.onclick = () => { const n = nodes.find((x) => x.id === el.dataset.node); (n.config.routes ||= []).push({ label: 'new_intent', examples: '', next: '' }); mark(); renderList(); }));
      $$('[data-delroute]').forEach((el) => (el.onclick = () => { const n = nodes.find((x) => x.id === el.dataset.node); n.config.routes.splice(Number(el.dataset.delroute), 1); mark(); renderList(); renderGraph(); }));
      $$('[data-label]').forEach((el) => (el.onchange = () => { nodes.find((x) => x.id === el.dataset.label).label = el.value; mark(); renderGraph(); }));
      $$('[data-rename]').forEach((el) => (el.onchange = () => {
        const old = el.dataset.rename, nu = el.value.trim().replace(/[^\w-]/g, '_');
        if (!nu || nodes.some((x) => x.id === nu)) { toast('Id must be unique', true); el.value = old; return; }
        for (const n of nodes) {
          if (n.id === old) n.id = nu;
          for (const e of ['next', 'nextTrue', 'nextFalse', 'nextError']) if (n[e] === old) n[e] = nu;
          if (n.config?.fallback === old) n.config.fallback = nu;
          for (const r of n.config?.routes || []) if (r.next === old) r.next = nu;
        }
        if (flow.startNodeId === old) flow.startNodeId = nu;
        selected = nu; mark(); renderList(); renderGraph();
      }));
      $$('[data-delnode]').forEach((el) => (el.onclick = () => {
        const id = el.dataset.delnode; nodes = nodes.filter((n) => n.id !== id);
        for (const n of nodes) { for (const e of ['next', 'nextTrue', 'nextFalse', 'nextError']) if (n[e] === id) delete n[e]; if (n.config?.fallback === id) delete n.config.fallback; for (const r of n.config?.routes || []) if (r.next === id) r.next = ''; }
        selected = null; mark(); renderList(); renderGraph();
      }));
    }
    function edgesOf(n) {
      const out = [];
      for (const e of NODE_EDGES[n.type] || []) if (n[e]) out.push([n[e], e === 'next' ? '' : e.replace('next', '').toLowerCase()]);
      for (const r of n.config?.routes || []) if (r.next) out.push([r.next, r.label]);
      if (n.config?.fallback) out.push([n.config.fallback, 'fallback']);
      return out;
    }
    function renderGraph() {
      // Layered layout: BFS depth from start node
      const depth = {}; const start = flow.startNodeId || nodes[0]?.id; const q = start ? [start] : []; if (start) depth[start] = 0;
      while (q.length) { const id = q.shift(); const n = nodes.find((x) => x.id === id); if (!n) continue; for (const [t] of edgesOf(n)) if (depth[t] === undefined && nodes.some((x) => x.id === t)) { depth[t] = depth[id] + 1; q.push(t); } }
      let maxD = Math.max(0, ...Object.values(depth)); for (const n of nodes) if (depth[n.id] === undefined) depth[n.id] = ++maxD;
      const rows = {}; for (const n of nodes) (rows[depth[n.id]] ||= []).push(n);
      const W = 150, H = 44, GX = 24, GY = 46, pos = {};
      const widest = Math.max(1, ...Object.values(rows).map((r) => r.length));
      const width = widest * (W + GX) + GX;
      Object.entries(rows).forEach(([d, r]) => { const off = (width - r.length * (W + GX) + GX) / 2; r.forEach((n, i) => (pos[n.id] = { x: off + i * (W + GX), y: 20 + Number(d) * (H + GY) })); });
      const height = 40 + (Math.max(0, ...Object.keys(rows).map(Number)) + 1) * (H + GY);
      let svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#94a3b8"/></marker></defs>`;
      for (const n of nodes) for (const [t, lbl] of edgesOf(n)) {
        const a = pos[n.id], b = pos[t]; if (!a || !b) continue;
        const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y;
        const d = y2 > y1 ? `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}` : `M${x1},${y1} C${x1 + 80},${y1 + 60} ${x2 + 80},${y2 - 60} ${x2},${y2}`;
        svg += `<path class="edge" d="${d}" marker-end="url(#ar)"/>`;
        if (lbl) svg += `<text class="elabel" x="${(x1 + x2) / 2 + 3}" y="${(y1 + y2) / 2}">${esc(lbl)}</text>`;
      }
      for (const n of nodes) {
        const p = pos[n.id], c = NODE_COLORS[n.type] || '#94a3b8';
        svg += `<g class="gnode ${n.id === selected ? 'sel' : ''}" data-g="${esc(n.id)}"><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8" stroke="${c}"/>
          <text x="${p.x + 8}" y="${p.y + 16}" fill="${c}" font-weight="700">${n.type.toUpperCase()}${n.id === start ? ' ★' : ''}</text>
          <text x="${p.x + 8}" y="${p.y + 32}" fill="#334155">${esc((n.label || n.id).slice(0, 22))}</text></g>`;
      }
      $('#graph').innerHTML = svg + '</svg>';
      $$('[data-g]').forEach((g) => (g.onclick = () => { selected = g.dataset.g; renderList(); renderGraph(); $('#card_' + CSS.escape(selected))?.scrollIntoView({ block: 'nearest' }); }));
    }
    renderList(); renderGraph();

    $('#startNode').onchange = (e) => { flow.startNodeId = e.target.value; mark(); renderGraph(); };
    $('#flowName').onchange = mark;
    $('#addNode').onclick = () => {
      const type = $('#addType').value; let i = 1; while (nodes.some((n) => n.id === `${type}${i}`)) i++;
      const n = { id: `${type}${i}`, type, label: `${type}${i}`, config: type === 'llmRouter' ? { routes: [] } : {} };
      if (selected) { const s = nodes.find((x) => x.id === selected); if (s && (NODE_EDGES[s.type] || []).includes('next') && !s.next) s.next = n.id; }
      nodes.push(n); selected = n.id; mark(); renderList(); renderGraph();
    };
    const save = async () => { const f = await api('PUT', '/flows/' + id, { name: $('#flowName').value, startNodeId: flow.startNodeId, nodes }); flow.name = f.name; dirty = false; $('#save').textContent = 'Save'; toast('Flow saved'); };
    $('#save').onclick = safe(save);
    $('#test').onclick = safe(async () => { await save(); openPlayground({ type: 'flow', id }); });
    $('#del').onclick = safe(async () => { if (!confirm('Delete this flow?')) return; await api('DELETE', '/flows/' + id); go('/flows'); });
    $('#json').onclick = () => {
      const txt = prompt('Edit flow nodes as JSON (paste to replace):', JSON.stringify(nodes));
      if (txt == null) return; try { const v = JSON.parse(txt); if (!Array.isArray(v)) throw 0; nodes = v; selected = null; mark(); renderList(); renderGraph(); } catch { toast('Invalid JSON array', true); }
    };
    const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    cleanup = () => window.removeEventListener('beforeunload', beforeUnload);
  }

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
    const [eps, flows, agents] = await Promise.all([api('GET', '/endpoints'), api('GET', '/flows'), api('GET', '/agents')]);
    const tName = (t) => t ? (t.type === 'flow' ? '🔀 ' + (flows.find((f) => f.id === t.id)?.name || '?') : '🤖 ' + (agents.find((a) => a.id === t.id)?.name || '?')) : '—';
    const cur = eps.find((e) => e.id === id);
    const targets = (sel) => [...flows.map((f) => ['flow', f]), ...agents.map((a) => ['agent', a])].map(([t, x]) => `<option value="${t}:${esc(x.id)}" ${sel && sel.type === t && sel.id === x.id ? 'selected' : ''}>${t === 'flow' ? 'Flow' : 'AI Agent'}: ${esc(x.name)}</option>`).join('');
    view().innerHTML = `<div class="page-hd"><h1>Endpoints</h1><span class="muted">Deploy flows and AI Agents to channels</span><span class="sp"></span><button class="btn primary" id="newEp">+ New endpoint</button></div>
      <div class="card"><table><tr><th>Name</th><th>Channel</th><th>Target</th><th>Status</th><th></th></tr>
      ${eps.map((e) => `<tr class="click" data-id="${esc(e.id)}"><td><b>${esc(e.name)}</b><div class="muted small">${esc(e.id)}</div></td><td><span class="pill">${esc(e.channel)}</span></td><td>${esc(tName(e.target))}</td><td>${e.enabled === false ? '<span class="pill closed">disabled</span>' : '<span class="pill bot">live</span>'}</td><td>›</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No endpoints</td></tr>'}</table></div>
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
          <label><input type="checkbox" id="e_en" ${ep.enabled !== false ? 'checked' : ''}>Enabled</label>
          <div class="row"><button class="btn primary" id="e_save">${isNew ? 'Create' : 'Save'}</button>${isNew ? '' : '<button class="btn danger" id="e_del">Delete</button>'}</div></div>
        ${isNew ? '' : `<div class="card"><h2>Integration</h2>${info[ch]}<p class="muted small">Endpoint id: <code>${esc(ep.id)}</code></p></div>`}</div>`;
      if (isNew) $('#e_ch').onchange = () => form({ ...ep, channel: $('#e_ch').value, name: $('#e_name').value });
      $('#e_save').onclick = safe(async () => {
        const [type, tid] = $('#e_target').value.split(':');
        const config = { ...cfg }; $$('[data-cfg]').forEach((i) => (config[i.dataset.cfg] = i.value.trim()));
        const body = { name: $('#e_name').value.trim(), target: { type, id: tid }, config, enabled: $('#e_en').checked };
        if (isNew) { body.channel = $('#e_ch').value; const r = await api('POST', '/endpoints', body); go('/endpoints/' + r.id); }
        else { await api('PUT', '/endpoints/' + ep.id, body); toast('Saved'); route(); }
      });
      if (!isNew) $('#e_del').onclick = safe(async () => { if (!confirm('Delete endpoint?')) return; await api('DELETE', '/endpoints/' + ep.id); go('/endpoints'); });
    };
    $('#newEp').onclick = () => form({});
    if (cur) form(cur);
  };

  // ---------------- transcript helper ----------------
  const transcript = (msgs) => msgs.map((m) => `<div class="msg ${esc(m.role)}">${m.role === 'liveAgent' ? `<b class="small">${esc(m.data?.agentName || 'Agent')}: </b>` : ''}${esc(m.text)}${m.data?.quickReplies ? `<div class="qrs">${m.data.quickReplies.map((q) => `<button disabled>${esc(q)}</button>`).join('')}</div>` : ''}<div class="meta">${esc(m.role)} · ${new Date(m.ts).toLocaleTimeString()}</div></div>`).join('');

  // ---------------- live inbox ----------------
  VIEWS.inbox = async (id) => {
    let rows = await api('GET', '/conversations?status=handover,human');
    let sel = id || rows[0]?.id || null;
    let shownStatus = null;
    const agentName = localStorage.getItem('mcb_agent_name') || 'Agent';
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
        ${['handover', 'human'].includes(c.status) ? `<a class="btn" href="#/inbox/${esc(c.id)}">Open in inbox</a>` : '<button class="btn" id="take">Take over</button>'}<button class="btn danger" id="del">Delete</button></div>
        <div class="grid g2"><div class="card"><h2>Transcript</h2><div class="transcript">${transcript(c.messages)}</div></div>
        <div><div class="card"><h2>Details</h2><table><tr><td class="muted">Channel</td><td>${esc(c.channel)}</td></tr><tr><td class="muted">Endpoint</td><td>${esc(c.endpointId)}</td></tr><tr><td class="muted">Target</td><td>${esc(c.target?.type)}: ${esc(c.target?.id)}</td></tr><tr><td class="muted">Started</td><td>${fmt(c.createdAt)}</td></tr><tr><td class="muted">Handovers</td><td>${c.handoverCount || 0}</td></tr></table></div>
        <div class="card"><h2>Context</h2><pre class="code">${esc(JSON.stringify(c.context, null, 2))}</pre></div>
        <div class="card"><h2>Execution trace</h2><pre class="code">${esc(JSON.stringify(c.trace.slice(-10), null, 2))}</pre></div></div></div>`;
      $('#take') && ($('#take').onclick = safe(async () => { await api('POST', `/conversations/${id}/takeover`, { agentName: localStorage.getItem('mcb_agent_name') || 'Agent' }); go('/inbox/' + id); }));
      $('#del').onclick = safe(async () => { if (!confirm('Delete conversation?')) return; await api('DELETE', '/conversations/' + id); go('/conversations'); });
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

  // ---------------- snapshots ----------------
  VIEWS.snapshots = async () => {
    const snaps = await api('GET', '/snapshots');
    view().innerHTML = `<div class="page-hd"><h1>Snapshots</h1><span class="muted">Version and roll back agents, flows, endpoints and knowledge</span><span class="sp"></span>
        <button class="btn" id="exp">⬇ Export project</button><label class="btn" style="margin:0">⬆ Import<input type="file" id="imp" accept=".json" class="hidden"></label><button class="btn primary" id="snap">+ Create snapshot</button></div>
      <div class="card"><table><tr><th>Name</th><th>Contents</th><th>Created</th><th></th></tr>
      ${snaps.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td class="small muted">${Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</td><td>${fmt(s.createdAt)}</td><td style="text-align:right"><button class="btn sm" data-restore="${esc(s.id)}">Restore</button> <button class="btn sm danger" data-del="${esc(s.id)}">×</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">No snapshots yet — create one before making big changes.</td></tr>'}</table></div>`;
    $('#snap').onclick = safe(async () => { const name = prompt('Snapshot name', `Snapshot ${new Date().toLocaleString()}`); if (name == null) return; await api('POST', '/snapshots', { name }); route(); });
    $$('[data-restore]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Restore this snapshot? Current agents, flows, endpoints and knowledge will be replaced.')) return; await api('POST', `/snapshots/${b.dataset.restore}/restore`); toast('Snapshot restored'); })));
    $$('[data-del]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Delete snapshot?')) return; await api('DELETE', '/snapshots/' + b.dataset.del); route(); })));
    $('#exp').onclick = safe(async () => { const d = await api('GET', '/export'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'mychatbot-project.json'; a.click(); });
    $('#imp').onchange = safe(async (e) => { const f = e.target.files[0]; if (!f || !confirm('Import will replace the current project. Continue?')) return; await api('POST', '/import', JSON.parse(await f.text())); toast('Project imported'); });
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
    log.insertAdjacentHTML('beforeend', `<div class="msg ${role}">${esc(text)}${data?.quickReplies ? `<div class="qrs">${data.quickReplies.map((q) => `<button type="button" data-qr="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}</div>`);
    $$('[data-qr]', log).forEach((b) => (b.onclick = () => pgSend(b.dataset.qr)));
    log.scrollTop = log.scrollHeight;
  };
  const pgSend = safe(async (text) => {
    const [type, id] = $('#pgTarget').value.split(':');
    pgAdd('user', text);
    const r = await api('POST', '/playground', { target: { type, id }, sessionId: pgSession, text });
    r.outputs.forEach((o) => pgAdd('bot', o.text, o.data));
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
