// Tool registry for AI agents: custom HTTP tools + built-in platform tools.
const knowledge = require('../knowledge');
const { renderDeep } = require('../util/template');
const { httpRequest } = require('../util/http');
const { buildScope } = require('./scope');
const mcp = require('./mcp');
const { R } = require('./resolver');

const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const toolName = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

// Returns [{ schema: {name, description, parameters}, run(args, ctx) }]
// A tool may return { __control: {type:'handover'|'exit'|'agentHandoff'}, result } to change conversation control.
async function buildTools(agent, { inFlow = false, conversation = null, trace = [] } = {}) {
  const tools = [];

  for (const t of agent.tools || []) {
    if (!t || !NAME_RE.test(t.name || '')) continue;
    if (t.type === 'mcp') {
      // MCP server: every tool it exposes becomes an agent tool "<name>_<tool>"
      const server = renderDeep({ url: t.config?.url, headers: t.config?.headers || {} }, conversation ? buildScope(conversation, {}) : {});
      try {
        const allowed = (t.config?.allowedTools || []).filter(Boolean);
        for (const mt of await mcp.listTools(server)) {
          if (allowed.length && !allowed.includes(mt.name)) continue;
          tools.push({
            schema: { name: toolName(`${t.name}_${mt.name}`), description: `${mt.description || mt.name} (via MCP server "${t.name}")`, parameters: mt.inputSchema || { type: 'object', properties: {} } },
            run: async (args) => { const r = await mcp.callTool(server, mt.name, args); return r.isError ? { error: r.text.slice(0, 4000) } : { result: r.text.slice(0, 6000) }; },
          });
        }
      } catch (e) { trace.push({ type: 'error', tool: t.name, error: `MCP server unavailable: ${e.message}` }); }
      continue;
    }
    tools.push({
      schema: { name: t.name, description: t.description || t.name, parameters: t.parameters || { type: 'object', properties: {} } },
      run: async (args, ctx) => {
        const scope = buildScope(ctx.conversation, { text: ctx.userText }, { args });
        if ((t.type || 'http') !== 'http') return { error: `Unsupported tool type ${t.type}` };
        const req = renderDeep({ method: t.config?.method || 'GET', url: t.config?.url, headers: t.config?.headers || {}, body: t.config?.body }, scope);
        const r = await httpRequest(req);
        const data = typeof r.data === 'string' ? r.data.slice(0, 4000) : r.data;
        if (t.config?.saveTo) ctx.conversation.context[t.config.saveTo] = data;
        return { status: r.status, data };
      },
    });
  }

  if (agent.knowledgeStoreIds?.length) {
    tools.push({
      schema: {
        name: 'knowledge_search',
        description: 'Search the company knowledge base. Use it for any factual question about products, policies, prices or procedures before answering.',
        parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search query' } }, required: ['query'] },
      },
      run: async (args) => ({ results: knowledge.search(agent.knowledgeStoreIds, args.query || '', agent.knowledgeTopK || 3).map((r) => ({ source: r.source, url: r.url, text: r.text })) }),
    });
  }

  tools.push({
    schema: {
      name: 'update_context',
      description: 'Remember a fact about the user or the case for later in the conversation (e.g. name, order number).',
      parameters: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'] },
    },
    run: async (args, ctx) => { if (args.key) ctx.conversation.context[String(args.key).slice(0, 64)] = args.value; return { ok: true }; },
  });

  if (agent.handoverEnabled !== false) {
    tools.push({
      schema: {
        name: 'handover_to_human',
        description: 'Transfer the conversation to a human agent. Use when the user asks for a human, is upset, or the request is outside your scope.',
        parameters: { type: 'object', properties: { reason: { type: 'string' }, summary: { type: 'string', description: 'Short case summary for the human agent' } } },
      },
      run: async (args) => ({ __control: { type: 'handover', queue: agent.handoverQueue || 'default', reason: args.reason, summary: args.summary }, result: { ok: true, queued: true } }),
    });
  }

  // AI-to-AI handover: transfer the conversation to a specialist agent
  const targets = (agent.handoffAgentIds || []).map((id) => R().get('agents', id)).filter((a) => a && a.id !== agent.id);
  if (targets.length) {
    tools.push({
      schema: {
        name: 'handover_to_agent',
        description: `Transfer the conversation to a specialist AI agent when the request is their speciality:\n${targets.map((a) => `- ${a.id}: ${a.name} — ${a.role || ''} ${a.handoffDescription || ''}`.trim()).join('\n')}`,
        parameters: { type: 'object', properties: { agentId: { type: 'string', enum: targets.map((a) => a.id) }, reason: { type: 'string', description: 'Why, and what the customer needs (shared with the specialist)' } }, required: ['agentId'] },
      },
      run: async (args) => targets.some((a) => a.id === args.agentId)
        ? { __control: { type: 'agentHandoff', agentId: args.agentId, reason: args.reason }, result: { ok: true, transferredTo: args.agentId } }
        : { error: 'Unknown agent' },
    });
  }

  if (inFlow) {
    tools.push({
      schema: {
        name: 'exit_agent',
        description: "Return control to the main flow when the user's request is complete or they want something outside your job.",
        parameters: { type: 'object', properties: { summary: { type: 'string' } } },
      },
      run: async (args) => ({ __control: { type: 'exit', summary: args.summary }, result: { ok: true } }),
    });
  }
  return tools;
}

module.exports = { buildTools };
