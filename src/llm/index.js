// Provider-agnostic LLM gateway.
// Internal message format:
//   { role: 'system'|'user'|'assistant'|'tool', content, toolCalls?: [{id,name,arguments}], toolCallId?, name? }
// chat() returns { content, toolCalls: [{ id, name, arguments }] }
const crypto = require('crypto');

const PROVIDERS = ['mock', 'openai', 'openaiCompatible', 'azureOpenAI', 'anthropic'];
const DEFAULT_KEY_ENV = { openai: 'OPENAI_API_KEY', openaiCompatible: 'OPENAI_COMPATIBLE_API_KEY', azureOpenAI: 'AZURE_OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };
const DEFAULT_MODEL = { openai: 'gpt-4o-mini', openaiCompatible: 'llama-3.1-8b-instruct', azureOpenAI: 'gpt-4o-mini', anthropic: 'claude-sonnet-5-5' };

const safeJson = (s) => { if (typeof s !== 'string') return s || {}; try { return JSON.parse(s); } catch { return {}; } };
const callId = () => 'call_' + crypto.randomBytes(5).toString('hex');

function resolve(llm = {}) {
  const provider = llm.provider || process.env.DEFAULT_LLM_PROVIDER || 'mock';
  if (!PROVIDERS.includes(provider)) throw new Error(`Unknown LLM provider "${provider}"`);
  const apiKey = llm.apiKey || process.env[llm.apiKeyEnv || DEFAULT_KEY_ENV[provider]] || '';
  return { ...llm, provider, apiKey, model: llm.model || process.env.DEFAULT_LLM_MODEL || DEFAULT_MODEL[provider] };
}

async function chat(llmConfig, { messages, tools = [], temperature, maxTokens = 1024 }) {
  const llm = resolve(llmConfig);
  const t = temperature ?? llm.temperature ?? 0.3;
  if (llm.provider === 'mock') return mockChat({ messages, tools });
  if (!llm.apiKey && llm.provider !== 'openaiCompatible') {
    throw new Error(`No API key for ${llm.provider}. Set ${llm.apiKeyEnv || DEFAULT_KEY_ENV[llm.provider]} or configure the agent's LLM.`);
  }
  if (llm.provider === 'anthropic') return anthropicChat(llm, messages, tools, t, maxTokens);
  return openaiChat(llm, messages, tools, t, maxTokens);
}

// ---------- OpenAI / OpenAI-compatible / Azure ----------
function toOpenAI(m) {
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return { role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.arguments || {}) } })) };
  }
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: String(m.content) };
  return { role: m.role, content: m.content || '' };
}

async function openaiChat(llm, messages, tools, temperature, maxTokens) {
  let url, headers = { 'content-type': 'application/json' };
  if (llm.provider === 'azureOpenAI') {
    // baseUrl e.g. https://myres.openai.azure.com ; model = deployment name
    url = `${String(llm.baseUrl).replace(/\/$/, '')}/openai/deployments/${llm.model}/chat/completions?api-version=${llm.apiVersion || '2024-10-21'}`;
    headers['api-key'] = llm.apiKey;
  } else {
    const base = (llm.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    url = `${base}/chat/completions`;
    if (llm.apiKey) headers.authorization = `Bearer ${llm.apiKey}`;
  }
  const body = { model: llm.model, messages: messages.map(toOpenAI), temperature, max_tokens: maxTokens };
  if (tools.length) body.tools = tools.map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.parameters } }));
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`LLM ${llm.provider} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  const m = j.choices?.[0]?.message || {};
  return {
    content: m.content || '',
    toolCalls: (m.tool_calls || []).map((tc) => ({ id: tc.id || callId(), name: tc.function.name, arguments: safeJson(tc.function.arguments) })),
    usage: j.usage,
  };
}

// ---------- Anthropic ----------
async function anthropicChat(llm, messages, tools, temperature, maxTokens) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') push('user', [{ type: 'text', text: m.content || ' ' }]);
    else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls || []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments || {} });
      if (blocks.length) push('assistant', blocks);
    } else if (m.role === 'tool') push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: String(m.content) }]);
  }
  const body = { model: llm.model, max_tokens: maxTokens, temperature, system, messages: out };
  if (tools.length) body.tools = tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.parameters }));
  const base = (llm.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': llm.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`LLM anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return {
    content: (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
    toolCalls: (j.content || []).filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, arguments: b.input || {} })),
    usage: j.usage,
  };
}

// ---------- Mock provider (deterministic, offline) ----------
function mockChat({ messages, tools }) {
  const names = new Set(tools.map((t) => t.name));
  const last = messages[messages.length - 1] || {};
  if (last.role === 'tool') {
    const r = safeJson(last.content);
    if (last.name === 'knowledge_search') {
      if (r.results?.length) {
        const q = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
        return { content: require('../knowledge').bestSentences(r.results[0].text, q, 2), toolCalls: [] };
      }
      return { content: "I couldn't find that in my knowledge base. I can connect you with a human agent if you'd like.", toolCalls: [] };
    }
    if (last.name === 'handover_to_agent') return { content: "Let me bring in our specialist for this — one moment.", toolCalls: [] };
    if (last.name === 'handover_to_human') return { content: "I'm connecting you with a human agent now — one moment please.", toolCalls: [] };
    if (last.name === 'exit_agent') return { content: '', toolCalls: [] };
    return { content: `Done: ${String(last.content).slice(0, 200)}`, toolCalls: [] };
  }
  const raw = String(last.content || '');
  const text = raw.toLowerCase();
  const call = (name, args) => ({ content: '', toolCalls: [{ id: callId(), name, arguments: args }] });
  if (names.has('handover_to_human') && /\b(human|real person|live agent|representative|operator)\b/.test(text)) return call('handover_to_human', { reason: 'User asked for a human' });
  if (names.has('exit_agent') && /\b(bye|goodbye|that'?s all|nothing else|main menu)\b/.test(text)) return call('exit_agent', { summary: 'User finished' });
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(text)) return { content: 'Hi there! How can I help you today?', toolCalls: [] };
  // AI-to-AI handover: pick a specialist whose description shares a significant word with the message
  const ho = tools.find((t) => t.name === 'handover_to_agent');
  if (ho) {
    for (const line of String(ho.description).split('\n').filter((l) => l.startsWith('- '))) {
      const m = /^- ([^:]+): (.*)$/.exec(line); if (!m) continue;
      const words = m[2].toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 6);
      if (words.some((w) => text.includes(w))) return call('handover_to_agent', { agentId: m[1].trim(), reason: `Customer said: ${raw}` });
    }
  }
  // custom / MCP tools: called when the message mentions the tool name (or its last words)
  const custom = tools.find((t) => {
    if (['knowledge_search', 'handover_to_human', 'handover_to_agent', 'exit_agent', 'update_context'].includes(t.name)) return false;
    const w = t.name.toLowerCase().split('_');
    for (let i = 0; i < w.length - 1; i++) if (text.includes(w.slice(i).join(' '))) return true;
    return false;
  });
  if (custom) {
    const args = {};
    for (const [k, p] of Object.entries(custom.parameters?.properties || {})) if (p.type === 'string' || !p.type) args[k] = raw;
    return call(custom.name, args);
  }
  if (names.has('knowledge_search') && text.length > 3) return call('knowledge_search', { query: raw });
  return { content: `You said: "${raw}". (Mock LLM — set a real provider on this agent for intelligent answers.)`, toolCalls: [] };
}

// ---------- Classification helper for router nodes ----------
async function classify(llmConfig, text, labels) {
  const llm = resolve(llmConfig);
  if (llm.provider === 'mock') {
    const t = text.toLowerCase();
    let best = null, score = 0;
    for (const l of labels) {
      const words = `${l.label} ${l.examples || ''}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
      const s = words.filter((w) => t.includes(w)).length;
      if (s > score) { score = s; best = l.label; }
    }
    return best;
  }
  const prompt = `Classify the user's message into exactly one of these categories:\n${labels.map((l) => `- ${l.label}${l.examples ? ` (e.g. ${l.examples})` : ''}`).join('\n')}\n- none\n\nReply with the category name only.`;
  const r = await chat(llmConfig, { messages: [{ role: 'system', content: prompt }, { role: 'user', content: text }], temperature: 0, maxTokens: 20 });
  const out = (r.content || '').trim().toLowerCase();
  const hit = labels.find((l) => out === l.label.toLowerCase()) || labels.find((l) => out.includes(l.label.toLowerCase()));
  return hit ? hit.label : null;
}

module.exports = { chat, classify, PROVIDERS, DEFAULT_MODEL, DEFAULT_KEY_ENV, resolve };
