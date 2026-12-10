// Flow engine: executes a graph of nodes. Each turn runs until a node needs user input.
//
// Node types (node.config fields):
//   say        { text, quickReplies[] }
//   question   { text, saveTo, validation: text|email|number|yesno|regex, pattern, reprompt, quickReplies[] }
//   condition  { left, op, right }            -> nextTrue / nextFalse
//   setContext { key, value }
//   http       { method, url, headers, body, saveTo } -> next / nextError
//   llmRouter  { routes: [{label, examples, next}], fallback, llm } -> route.next / fallback
//   aiAgent    { agentId, intro, useInput }   -> runs until the agent calls exit_agent -> next
//              (useInput: hand the current user message to the agent; otherwise say intro and wait)
//   handover   { text, queue }
//   end        { text }
const store = require('../store');
const llm = require('../llm');
const { render, renderDeep, parseValue, evalCondition } = require('../util/template');
const { httpRequest } = require('../util/http');
const { runAgent } = require('./agentRunner');
const { buildScope } = require('./scope');

const NODE_TYPES = ['say', 'question', 'condition', 'setContext', 'http', 'llmRouter', 'aiAgent', 'handover', 'end'];

function validate(node, text) {
  const v = node.config?.validation || 'text';
  const t = String(text || '').trim();
  switch (v) {
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : null;
    case 'number': return t !== '' && !isNaN(Number(t)) ? Number(t) : null;
    case 'yesno': if (/^(y|yes|yeah|yep|sure|ok|correct)\b/i.test(t)) return true; if (/^(n|no|nope|nah)\b/i.test(t)) return false; return null;
    case 'regex': try { return new RegExp(node.config.pattern || '.*', 'i').test(t) ? t : null; } catch { return t; }
    default: return t ? t : null;
  }
}

async function runFlow({ flow, conversation, input }) {
  const state = (conversation.state ||= {});
  const outputs = []; // { text, data? }
  const trace = [];
  const say = (text, data) => { const t = render(text, buildScope(conversation, input)); if (t && t.trim()) outputs.push({ text: t, data }); };
  const nodes = flow.nodes || [];
  const find = (id) => nodes.find((n) => n.id === id);
  let control = null;
  let inputConsumed = false;
  let nodeId;

  const enterAgent = async (node, text) => {
    const agent = store.get('agents', node.config?.agentId);
    if (!agent) { say('(Configuration error: AI Agent not found.)'); return { exit: true }; }
    const r = await runAgent({ agent, conversation, userText: text, inFlow: true });
    r.outputs.forEach((o) => say(o));
    trace.push(...r.trace);
    if (r.control?.type === 'handover') { control = r.control; return { stop: true }; }
    if (r.control?.type === 'exit') return { exit: true };
    state.waitingNodeId = node.id; return { stop: true };
  };

  // Resume a node that was waiting for input
  if (state.waitingNodeId && find(state.waitingNodeId)) {
    const node = find(state.waitingNodeId);
    state.waitingNodeId = null;
    if (node.type === 'question') {
      const val = validate(node, input.text);
      if (val === null) {
        say(node.config?.reprompt || "Sorry, I didn't get that. " + (node.config?.text || ''), node.config?.quickReplies?.length ? { quickReplies: node.config.quickReplies } : undefined);
        state.waitingNodeId = node.id;
        return { outputs, control, trace };
      }
      if (node.config?.saveTo) conversation.context[node.config.saveTo] = val;
      inputConsumed = true;
      nodeId = node.next;
    } else if (node.type === 'aiAgent') {
      const r = await enterAgent(node, input.text);
      inputConsumed = true;
      if (r.stop) return { outputs, control, trace };
      nodeId = node.next;
    }
  } else {
    nodeId = flow.startNodeId || nodes[0]?.id;
  }

  let guard = 0;
  while (nodeId && guard++ < 100) {
    const node = find(nodeId);
    if (!node) break;
    const c = node.config || {};
    const scope = buildScope(conversation, input);
    trace.push({ type: 'node', nodeId: node.id, nodeType: node.type, label: node.label });
    switch (node.type) {
      case 'say':
        say(c.text, c.quickReplies?.length ? { quickReplies: c.quickReplies } : undefined); nodeId = node.next; break;
      case 'question':
        say(c.text, c.quickReplies?.length ? { quickReplies: c.quickReplies } : undefined);
        state.waitingNodeId = node.id; return { outputs, control, trace };
      case 'condition':
        nodeId = evalCondition(c, scope) ? node.nextTrue : node.nextFalse; break;
      case 'setContext':
        if (c.key) conversation.context[c.key] = parseValue(render(c.value ?? '', scope)); nodeId = node.next; break;
      case 'http': {
        try {
          const r = await httpRequest(renderDeep({ method: c.method || 'GET', url: c.url, headers: c.headers || {}, body: c.body ? parseValue(c.body) : undefined }, scope));
          if (c.saveTo) conversation.context[c.saveTo] = r.data;
          trace.push({ type: 'http', status: r.status });
          nodeId = r.ok ? node.next : (node.nextError || node.next);
        } catch (e) {
          trace.push({ type: 'http', error: e.message });
          nodeId = node.nextError || node.next;
        }
        break;
      }
      case 'llmRouter': {
        const agentLlm = c.agentId ? store.get('agents', c.agentId)?.llm : null;
        let label = null;
        try { label = await llm.classify(c.llm || agentLlm || {}, input.text || '', c.routes || []); } catch (e) { trace.push({ type: 'error', error: e.message }); }
        const route = (c.routes || []).find((r) => r.label === label);
        trace.push({ type: 'route', label });
        conversation.context.lastIntent = label;
        nodeId = route ? route.next : c.fallback; break;
      }
      case 'aiAgent': {
        let r;
        if (!c.useInput || !input.text) { say(c.intro); state.waitingNodeId = node.id; return { outputs, control, trace }; }
        r = await enterAgent(node, input.text);
        inputConsumed = true;
        if (r.stop) return { outputs, control, trace };
        nodeId = node.next; break;
      }
      case 'handover':
        say(c.text || 'Connecting you with a human agent…');
        control = { type: 'handover', reason: c.queue || 'flow', summary: render(c.summary || '', scope) };
        state.waitingNodeId = null; return { outputs, control, trace };
      case 'end':
        say(c.text, c.quickReplies?.length ? { quickReplies: c.quickReplies } : undefined); nodeId = null; break;
      default:
        trace.push({ type: 'error', error: `Unknown node type ${node.type}` }); nodeId = node.next;
    }
  }
  // Flow finished — next message starts from the top again (context is kept)
  state.waitingNodeId = null;
  return { outputs, control, trace };
}

module.exports = { runFlow, NODE_TYPES };
