// Flow engine (Cognigy-style). Executes a graph of nodes until a node waits for input.
//
// Nodes: { id, type, label, config, next, nextTrue, nextFalse, nextError, nextEscalation, nextNotFound }
// State:  conversation.state = { flowId, waitingNodeId, attempts, stack: [{ flowId, nodeId }] }
//
// Supported node types (see NODE_TYPES below and docs in README):
//   Basic:     say, question, end, sleep
//   Logic:     condition (If), lookup (Switch), goTo, executeFlow, code
//   Data:      setContext (Add to Context), updateProfile, goal
//   Services:  http
//   AI:        aiAgent, llmPrompt, llmRouter, searchExtract (Search Extract Output)
//   Handover:  handover
const vm = require('vm');
const crypto = require('crypto');
const store = require('../store');
const llm = require('../llm');
const nlu = require('../nlu');
const knowledge = require('../knowledge');
const profiles = require('./profiles');
const { render, renderDeep, parseValue, evalCondition } = require('../util/template');
const { httpRequest } = require('../util/http');
const { runAgentChain } = require('./agentRunner');
const { buildScope } = require('./scope');
const { R } = require('./resolver');
const i18n = require('./i18n');

const NODE_TYPES = ['say', 'question', 'xApp', 'condition', 'lookup', 'setContext', 'updateProfile', 'code', 'http', 'llmPrompt', 'llmRouter', 'searchExtract', 'aiAgent', 'goal', 'sleep', 'goTo', 'executeFlow', 'handover', 'end'];
const QUESTION_TYPES = ['text', 'yesNo', 'number', 'date', 'time', 'email', 'phone', 'url', 'slot', 'intent', 'regex', 'llm'];
const MAX_STEPS = 200;

// ---------- question answer validation ----------
async function validateAnswer(c, input, conversation) {
  const t = String(input.text || '').trim();
  const first = (k) => input.slots?.[k]?.[0];
  // v1 compatibility: config.validation (text|email|number|yesno|regex)
  const type = c.type || { yesno: 'yesNo' }[c.validation] || c.validation || 'text';
  switch (type) {
    case 'yesNo':
      if (/^(y|yes|yeah|yep|sure|ok|okay|correct|right|có|đúng|vâng|ừ)\b/i.test(t)) return true;
      if (/^(n|no|nope|nah|không|ko|sai)\b/i.test(t)) return false;
      return null;
    case 'number': return first('NUMBER') ?? null;
    case 'date': return first('DATE')?.start ?? null;
    case 'time': return first('TIME')?.time ?? null;
    case 'email': return first('EMAIL') ?? null;
    case 'phone': return first('PHONE') ?? null;
    case 'url': return first('URL') ?? null;
    case 'slot': return c.slot ? (first(c.slot) ?? null) : null;
    case 'intent': {
      if (!input.intent) return null;
      const allowed = (c.intents || []).filter(Boolean);
      return !allowed.length || allowed.includes(input.intent) ? input.intent : null;
    }
    case 'regex': try { const m = new RegExp(c.pattern || '.*', 'i').exec(t); return m ? m[0] : null; } catch { return t || null; }
    case 'llm': {
      if (!t) return null;
      const agent = c.agentId ? R().get('agents', c.agentId) : null;
      const r = await llm.chat(agent?.llm || {}, {
        temperature: 0, maxTokens: 150,
        messages: [
          { role: 'system', content: `Extract the following from the user's message: ${c.entity || 'the answer'}.\nReply ONLY with JSON: {"value": <extracted value or null>}` },
          { role: 'user', content: t },
        ],
      });
      const m = /\{[\s\S]*\}/.exec(r.content || '');
      if (!m) return llm.resolve(agent?.llm).provider === 'mock' ? t : null;
      try { const v = JSON.parse(m[0]).value; return v === undefined ? null : v; } catch { return null; }
    }
    default: return t || null;
  }
}

// ---------- code node sandbox ----------
// NOTE: node:vm is NOT a security boundary. Only trusted builders should edit Code nodes.
async function runCode(code, sandbox, timeoutMs = 1000) {
  const ctx = vm.createContext({ ...sandbox, JSON, Math, Date, Number, String, Array, Object, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent });
  const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'code-node.js' });
  const p = script.runInContext(ctx, { timeout: timeoutMs });
  let timer;
  return Promise.race([p, new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('Code node timed out')), timeoutMs * 2)))]).finally(() => clearTimeout(timer));
}

const xappUrl = (token) => `${process.env.PUBLIC_URL || ''}/xapp/${token}`;

// ---------- engine ----------
async function runFlowTurn({ conversation, rootFlowId, input: raw = {} }) {
  const state = (conversation.state ||= {});
  state.stack ||= [];
  const getFlow = (id) => (id ? R().get('flows', id) : null);
  let flow = getFlow(state.flowId) || getFlow(rootFlowId);
  if (!flow) throw new Error('Flow not found');
  state.flowId = flow.id;

  // ---- language: resolve locale, optionally translate the input for intent matching ----
  const settings = i18n.settingsOf(conversation.projectId);
  const locale = i18n.resolveLocale(conversation, raw.text, raw.data);
  const foreign = locale !== settings.defaultLocale;
  const analyzeInput = async (text, f) => {
    const a = await nlu.analyze(text, f);
    if (!a.intent && foreign && settings.autoTranslate && text) {
      const t = await i18n.translate(text, settings.defaultLocale, conversation.projectId, locale);
      if (t !== text) { const b = await nlu.analyze(t, f); a.intent = b.intent; a.intentScore = b.intentScore; a.slots = { ...b.slots, ...a.slots }; a.translatedText = t; }
    }
    return { ...a, text, locale };
  };
  let input = { ...(await analyzeInput(raw.text, flow)), data: raw.data || {} };
  conversation.lastInput = { text: input.text, intent: input.intent, intentScore: input.intentScore, slots: input.slots };

  const profile = conversation.profileId ? store.get('profiles', conversation.profileId) : null;
  const outputs = [];
  const trace = [{ type: 'nlu', flow: flow.name, intent: input.intent, score: input.intentScore, slots: Object.keys(input.slots) }];
  let control = null;

  const scope = () => buildScope(conversation, input, { profile: profile?.data || {} });
  const emit = (text, data) => {
    const src = text || data?.richMedia?.text || '';
    const t = src ? render(String(src), scope()) : '';
    const d = data && Object.keys(data).length ? renderDeep(data, scope()) : undefined;
    if ((t && t.trim()) || d?.richMedia) outputs.push(d ? { text: t, data: d } : { text: t });
  };
  const sayData = (c) => {
    const d = {};
    if (c.quickReplies?.length) d.quickReplies = c.quickReplies;
    if (c.richMedia && typeof c.richMedia === 'object' && c.richMedia.type) d.richMedia = c.richMedia;
    return d;
  };
  const find = (id) => (flow.nodes || []).find((n) => n.id === id);
  const switchFlow = async (target) => {
    flow = target; state.flowId = target.id;
    input = { ...(await analyzeInput(input.text, flow)), data: input.data };
  };
  // auto-translate outputs that are not in the customer's language (localized content is left alone)
  const done = async () => {
    if (foreign && settings.autoTranslate) {
      for (const o of outputs) {
        if (o.text && i18n.detect(o.text) !== locale) o.text = await i18n.translate(o.text, locale, conversation.projectId);
        const rm = o.data?.richMedia;
        if (rm?.type === 'gallery' || rm?.type === 'list') for (const it of rm.items || []) { if (it.title) it.title = await i18n.translate(it.title, locale, conversation.projectId); if (it.subtitle) it.subtitle = await i18n.translate(it.subtitle, locale, conversation.projectId); }
      }
    }
    return { outputs, control, trace };
  };

  const enterAgent = async (node, text) => {
    if (!R().get('agents', node.config?.agentId)) { emit('(Configuration error: AI Agent not found.)'); return 'exit'; }
    const scopeKey = `node:${node.id}`;
    const r = await runAgentChain({ agentId: node.config.agentId, conversation, userText: text, inFlow: true, scopeKey });
    if (r.control?.type === 'exit' || r.control?.type === 'handover') delete conversation.activeAgents?.[scopeKey];
    r.outputs.forEach((o) => emit(o));
    trace.push(...r.trace);
    if (r.control?.type === 'handover') { control = r.control; return 'stop'; }
    if (r.control?.type === 'exit') return 'exit';
    state.waitingNodeId = node.id; return 'stop';
  };

  let nodeId;
  // ---- resume a waiting node ----
  if (state.waitingNodeId && find(state.waitingNodeId)) {
    const node = find(state.waitingNodeId);
    const c = i18n.localize(node.config || {}, locale);
    state.waitingNodeId = null;
    // answers to questions are not intent attempts (Insights), unless the question collects free requests
    if (!(node.type === 'question' && c.intentAttempt)) conversation.lastInput.answered = node.type;
    if (node.type === 'question') {
      const val = await validateAnswer(c, input, conversation);
      if (val === null || val === undefined) {
        state.attempts = (state.attempts || 0) + 1;
        const max = Number(c.maxAttempts) || 0;
        trace.push({ type: 'question', nodeId: node.id, valid: false, attempt: state.attempts });
        if (max && state.attempts >= max && node.nextEscalation) { state.attempts = 0; nodeId = node.nextEscalation; }
        else {
          emit(c.reprompt || `Sorry, I didn't get that. ${c.text || ''}`, sayData(c));
          state.waitingNodeId = node.id; return done();
        }
      } else {
        state.attempts = 0;
        input.result = val;
        if (c.saveTo) conversation.context[c.saveTo] = val;
        if (c.profileField && conversation.profileId) profiles.update(conversation.profileId, c.profileField, val);
        trace.push({ type: 'question', nodeId: node.id, valid: true, value: val });
        nodeId = node.next;
      }
    } else if (node.type === 'xApp') {
      const sub = input.data?.xapp;
      if (sub && input.data?.xappSession && input.data.xappSession === state.xappSession) {
        if (c.saveTo) conversation.context[c.saveTo] = sub;
        input.result = sub; state.xappSession = null; state.attempts = 0;
        trace.push({ type: 'xApp', nodeId: node.id, submitted: true });
        nodeId = node.next;
      } else {
        state.attempts = (state.attempts || 0) + 1;
        if (Number(c.maxAttempts) && state.attempts >= Number(c.maxAttempts) && node.nextEscalation) { state.xappSession = null; state.attempts = 0; nodeId = node.nextEscalation; }
        else {
          emit(c.reprompt || 'Please complete the form to continue 👇', { richMedia: { type: 'xapp', url: xappUrl(state.xappSession), title: c.title || 'Form', buttonText: c.buttonText || 'Open form' } });
          state.waitingNodeId = node.id; return done();
        }
      }
    } else if (node.type === 'aiAgent') {
      const r = await enterAgent(node, input.text);
      if (r === 'stop') return done();
      nodeId = node.next;
    }
  } else {
    state.attempts = 0;
    nodeId = state.pendingStart || flow.startNodeId || flow.nodes?.[0]?.id;
  }
  state.pendingStart = null;

  for (let steps = 0; steps < MAX_STEPS; steps++) {
    // end of a path: return from Execute Flow, or finish the turn
    if (!nodeId) {
      const ret = state.stack.pop();
      if (!ret) break;
      const f = getFlow(ret.flowId); if (!f) break;
      await switchFlow(f); nodeId = ret.nodeId; continue;
    }
    const node = find(nodeId);
    if (!node) { trace.push({ type: 'error', error: `Node ${nodeId} not found in ${flow.name}` }); break; }
    const c = i18n.localize(node.config || {}, locale);
    trace.push({ type: 'node', flowId: flow.id, flow: flow.name, nodeId: node.id, nodeType: node.type });

    switch (node.type) {
      case 'say': emit(c.text, sayData(c)); nodeId = node.next; break;

      case 'xApp': {
        const sc = scope();
        const token = crypto.randomBytes(18).toString('base64url');
        store.insert('xappSessions', {
          id: token, projectId: conversation.projectId, conversationId: conversation.id, flowId: flow.id, nodeId: node.id,
          title: render(c.title || 'Form', sc), description: render(c.description || '', sc), mode: c.mode === 'html' ? 'html' : 'form',
          fields: renderDeep(c.fields || [], sc), html: c.mode === 'html' ? render(c.html || '', sc) : '', submitLabel: c.submitLabel || 'Submit', submitText: c.submitText || '',
          status: 'open', expiresAt: new Date(Date.now() + (Number(c.ttlMinutes) || 60) * 60e3).toISOString(),
        }, 'xapp');
        state.xappSession = token; state.attempts = 0;
        emit(c.text || 'Please fill in this short form 👇', { richMedia: { type: 'xapp', url: xappUrl(token), title: c.title || 'Form', buttonText: c.buttonText || 'Open form' } });
        state.waitingNodeId = node.id;
        return done();
      }

      case 'question':
        emit(c.text, sayData(c));
        state.waitingNodeId = node.id; state.attempts = 0;
        return done();

      case 'condition': nodeId = evalCondition(c, scope()) ? node.nextTrue : node.nextFalse; break;

      case 'lookup': {
        const v = String(render(c.value || '{{input.intent}}', scope())).toLowerCase();
        const hit = (c.cases || []).find((k) => String(k.value).toLowerCase() === v);
        trace.push({ type: 'lookup', value: v, matched: hit?.value ?? 'default' });
        nodeId = hit ? hit.next : c.default; break;
      }

      case 'setContext': {
        const key = c.key; if (!key) { nodeId = node.next; break; }
        const val = parseValue(render(c.value ?? '', scope()));
        const mode = c.mode || 'set';
        if (mode === 'remove') delete conversation.context[key];
        else if (mode === 'append') { const cur = conversation.context[key]; conversation.context[key] = Array.isArray(cur) ? [...cur, val] : cur == null ? [val] : [cur, val]; }
        else conversation.context[key] = val;
        nodeId = node.next; break;
      }

      case 'updateProfile':
        if (conversation.profileId && c.field) { profiles.update(conversation.profileId, c.field, parseValue(render(c.value ?? '', scope()))); if (profile) Object.assign(profile, store.get('profiles', profile.id)); }
        nodeId = node.next; break;

      case 'goal':
        (conversation.goals ||= []);
        if (c.name && !conversation.goals.some((g) => g.name === c.name)) conversation.goals.push({ name: c.name, ts: store.now() });
        nodeId = node.next; break;

      case 'code': {
        let nextOverride = null;
        const api = {
          output: (text, data) => emit(text, data),
          setNext: (id) => { nextOverride = id; },
          log: (...a) => trace.push({ type: 'log', msg: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') }),
        };
        try {
          const ret = await runCode(c.code || '', { input: JSON.parse(JSON.stringify(input)), context: conversation.context, profile: profile?.data || {}, actions: api, console: { log: api.log } }, Number(c.timeoutMs) || 1000);
          if (typeof ret === 'string' && ret) emit(ret);
          if (profile) store.touch(profile);
          nodeId = nextOverride || node.next;
        } catch (e) { trace.push({ type: 'error', nodeId: node.id, error: e.message }); nodeId = node.nextError || node.next; }
        break;
      }

      case 'http': {
        try {
          const req = renderDeep({ method: c.method || 'GET', url: c.url, headers: c.headers || {}, body: c.body ? parseValue(c.body) : undefined, timeoutMs: Number(c.timeoutMs) || 10000 }, scope());
          const r = await httpRequest(req);
          if (c.saveTo) conversation.context[c.saveTo] = r.data;
          trace.push({ type: 'http', status: r.status });
          nodeId = r.ok ? node.next : (node.nextError || node.next);
        } catch (e) { trace.push({ type: 'http', error: e.message }); nodeId = node.nextError || node.next; }
        break;
      }

      case 'llmPrompt': {
        try {
          const agent = c.agentId ? R().get('agents', c.agentId) : null;
          const s = scope();
          const r = await llm.chat(agent?.llm || {}, { temperature: c.temperature != null && c.temperature !== '' ? Number(c.temperature) : undefined, maxTokens: Number(c.maxTokens) || 512, messages: [{ role: 'system', content: render(c.system || 'You are a helpful assistant for a customer service chat.', s) }, { role: 'user', content: render(c.prompt || '{{input.text}}', s) }] });
          let out = (r.content || '').trim();
          if (c.parseJson) { const m = /[[{][\s\S]*[\]}]/.exec(out); try { out = m ? JSON.parse(m[0]) : out; } catch { /* keep text */ } }
          if (c.saveTo) conversation.context[c.saveTo] = out;
          if (c.output !== false && typeof out === 'string') emit(out);
          nodeId = node.next;
        } catch (e) { trace.push({ type: 'error', nodeId: node.id, error: e.message }); nodeId = node.nextError || node.next; }
        break;
      }

      case 'searchExtract': {
        const s = scope();
        const query = render(c.query || '{{input.text}}', s);
        const results = knowledge.search(c.storeIds || [], query, Number(c.topK) || 3);
        if (c.saveTo) conversation.context[c.saveTo] = results.map((r) => ({ source: r.source, url: r.url, text: r.text, score: r.score }));
        trace.push({ type: 'knowledge', query, hits: results.length });
        if (!results.length) { if (c.notFoundText) emit(c.notFoundText); nodeId = node.nextNotFound || node.next; break; }
        const mode = c.mode || 'extractOutput';
        if (mode !== 'search') {
          let answer;
          const agent = c.agentId ? R().get('agents', c.agentId) : null;
          if (llm.resolve(agent?.llm).provider === 'mock') answer = knowledge.bestSentences(results[0].text, query, 2);
          else {
            const r = await llm.chat(agent?.llm || {}, { temperature: 0.2, maxTokens: 400, messages: [
              { role: 'system', content: `Answer the user's question using ONLY the sources below. If they do not contain the answer, say you don't know. Be concise.${c.instructions ? '\n' + c.instructions : ''}\n\n${results.map((x, i) => `[${i + 1}] ${x.source}\n${x.text}`).join('\n\n')}` },
              { role: 'user', content: query },
            ] });
            answer = (r.content || '').trim();
          }
          if (c.saveTo) conversation.context[`${c.saveTo}Answer`] = answer;
          if (mode === 'extractOutput') {
            const sources = [...new Map(results.map((r) => [r.sourceId, { title: r.source, url: r.url }])).values()];
            emit(answer, c.showSources === false ? undefined : { sources });
          }
        }
        nodeId = node.next; break;
      }

      case 'llmRouter': {
        const agentLlm = c.agentId ? R().get('agents', c.agentId)?.llm : null;
        let label = null;
        try { label = await llm.classify(c.llm || agentLlm || {}, input.text || '', c.routes || []); } catch (e) { trace.push({ type: 'error', error: e.message }); }
        const route = (c.routes || []).find((r) => r.label === label);
        trace.push({ type: 'route', label });
        conversation.context.lastIntent = label || input.intent || null;
        nodeId = route ? route.next : c.fallback; break;
      }

      case 'aiAgent': {
        if (!c.useInput || !input.text) { emit(c.intro); state.waitingNodeId = node.id; return done(); }
        const r = await enterAgent(node, input.text);
        if (r === 'stop') return done();
        nodeId = node.next; break;
      }

      case 'sleep': await new Promise((res) => setTimeout(res, Math.min(Number(c.ms) || 0, 5000))); nodeId = node.next; break;

      case 'goTo': {
        const target = getFlow(c.flowId) || flow;
        await switchFlow(target);
        trace.push({ type: 'goTo', flow: target.name });
        nodeId = c.nodeId || target.startNodeId || target.nodes?.[0]?.id;
        if (c.mode === 'wait') { state.waitingNodeId = null; state.pendingStart = nodeId; return done(); }
        break;
      }

      case 'executeFlow': {
        const target = getFlow(c.flowId);
        if (!target) { trace.push({ type: 'error', error: 'Execute Flow: flow not found' }); nodeId = node.next; break; }
        if (state.stack.length > 10) { trace.push({ type: 'error', error: 'Execute Flow: max depth' }); nodeId = node.next; break; }
        state.stack.push({ flowId: flow.id, nodeId: node.next || null });
        await switchFlow(target);
        nodeId = c.nodeId || target.startNodeId || target.nodes?.[0]?.id; break;
      }

      case 'handover':
        emit(c.text || 'Connecting you with a human agent…');
        control = { type: 'handover', queue: c.queue || 'default', reason: c.reason || '', summary: render(c.summary || '', scope()) };
        state.waitingNodeId = null; state.stack = [];
        return done();

      case 'end':
        emit(c.text, sayData(c));
        state.stack = [];
        if (!c.stayInFlow) state.flowId = null; // back to the endpoint's main flow
        nodeId = null; state.waitingNodeId = null;
        return done();

      default:
        trace.push({ type: 'error', error: `Unknown node type ${node.type}` }); nodeId = node.next;
    }
  }
  state.waitingNodeId = null;
  return done();
}

module.exports = { runFlowTurn, NODE_TYPES, QUESTION_TYPES, validateAnswer };
