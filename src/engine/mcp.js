// Minimal MCP (Model Context Protocol) client — Streamable HTTP transport.
// Lets AI Agents use tools from any MCP server: tools/list → function tools, tools/call → results.
const PROTOCOL = '2025-06-18';
const sessions = new Map();   // key -> { sessionId, ready }
const toolCache = new Map();  // key -> { tools, at }
let rpcId = 1;

const keyOf = (server) => `${server.url}|${JSON.stringify(server.headers || {})}`;

async function post(server, body, sessionId) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, ...(server.headers || {}) };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), server.timeoutMs || 15000);
  try {
    const res = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const sid = res.headers.get('mcp-session-id');
    if (res.status === 202 || res.status === 204) return { sid, msg: null };
    if (!res.ok) throw new Error(`MCP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const ct = res.headers.get('content-type') || '';
    const text = await res.text();
    let msg = null;
    if (ct.includes('text/event-stream')) {
      // take the JSON-RPC response that matches our request id
      for (const block of text.split(/\n\n+/)) {
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (!data) continue;
        try { const m = JSON.parse(data); if (m.id === body.id) { msg = m; break; } } catch { /* skip */ }
      }
    } else if (text) msg = JSON.parse(text);
    return { sid, msg };
  } finally { clearTimeout(t); }
}

async function session(server) {
  const key = keyOf(server);
  const s = sessions.get(key);
  if (s?.ready) return s.sessionId;
  const init = await post(server, { jsonrpc: '2.0', id: rpcId++, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'MyChatBot', version: '3.0' } } });
  if (init.msg?.error) throw new Error(`MCP initialize: ${init.msg.error.message}`);
  const sessionId = init.sid || null;
  await post(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId).catch(() => {});
  sessions.set(key, { sessionId, ready: true });
  return sessionId;
}

async function rpc(server, method, params) {
  let sid = await session(server);
  let r = await post(server, { jsonrpc: '2.0', id: rpcId++, method, params }, sid).catch((e) => ({ error: e }));
  if (r.error || r.msg?.error?.code === -32001) { // session expired → re-initialize once
    sessions.delete(keyOf(server)); sid = await session(server);
    r = await post(server, { jsonrpc: '2.0', id: rpcId++, method, params }, sid);
  }
  if (r.msg?.error) throw new Error(`MCP ${method}: ${r.msg.error.message}`);
  return r.msg?.result;
}

async function listTools(server) {
  const key = keyOf(server);
  const c = toolCache.get(key);
  if (c && Date.now() - c.at < (server.cacheSeconds ?? 300) * 1000) return c.tools;
  const tools = [];
  let cursor;
  for (let i = 0; i < 10; i++) {
    const r = await rpc(server, 'tools/list', cursor ? { cursor } : {});
    tools.push(...(r?.tools || []));
    cursor = r?.nextCursor; if (!cursor) break;
  }
  toolCache.set(key, { tools, at: Date.now() });
  return tools;
}

async function callTool(server, name, args) {
  const r = await rpc(server, 'tools/call', { name, arguments: args || {} });
  const text = (r?.content || []).map((c) => (c.type === 'text' ? c.text : c.type === 'resource' ? JSON.stringify(c.resource) : `[${c.type}]`)).join('\n');
  return { isError: !!r?.isError, text: text || JSON.stringify(r?.structuredContent || r || {}), structured: r?.structuredContent };
}

module.exports = { listTools, callTool };
