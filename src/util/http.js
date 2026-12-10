// Outbound HTTP used by HTTP flow nodes and HTTP tools.
async function httpRequest({ method = 'GET', url, headers = {}, body, timeoutMs = 10000 }) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error(`Invalid URL: ${url}`);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const opts = { method: method.toUpperCase(), headers: { ...headers }, signal: ctrl.signal };
    if (body != null && opts.method !== 'GET' && opts.method !== 'HEAD') {
      if (typeof body === 'string') opts.body = body;
      else { opts.body = JSON.stringify(body); opts.headers['content-type'] ||= 'application/json'; }
    }
    const res = await fetch(url, opts);
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, ok: res.ok, data };
  } finally { clearTimeout(t); }
}
module.exports = { httpRequest };
