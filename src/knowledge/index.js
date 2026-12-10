// Knowledge AI: chunking + BM25 lexical retrieval over knowledge stores.
// Upgrade path: replace search() with embeddings + a vector DB (pgvector, Qdrant…).
const store = require('../store');
const { R } = require('../engine/resolver');

const STOP = new Set('a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who why will with you your can do does my me we our'.split(' '));
const tokenize = (s) => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w));

// Paragraph-aware chunking: paragraphs are packed up to `size` chars; long
// paragraphs are split on sentence boundaries. Never cuts mid-word.
function chunkText(text, size = 500) {
  const paras = String(text).replace(/\r/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const pieces = [];
  for (const p of paras) {
    if (p.length <= size) { pieces.push(p); continue; }
    let cur = '';
    for (const s of p.match(/[^.!?]+[.!?]*\s*/g) || [p]) {
      if ((cur + s).length > size && cur) { pieces.push(cur.trim()); cur = ''; }
      cur += s;
    }
    if (cur.trim()) pieces.push(cur.trim());
  }
  const chunks = []; let cur = '';
  for (const p of pieces) {
    if (cur && (cur.length + p.length + 2) > size) { chunks.push(cur); cur = p; }
    else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*(\n\s*)+/g, '\n\n').trim();
}

function addSource(storeId, { title, text, url, type = 'text' }) {
  const chunks = chunkText(text).map((t, i) => ({ i, text: t }));
  const projectId = store.get('knowledgeStores', storeId)?.projectId;
  return store.insert('knowledgeSources', { projectId, storeId, title: title || url || 'Untitled', url: url || null, type, chunks, chars: text.length }, 'src');
}

async function addUrlSource(storeId, url, title) {
  const res = await fetch(url, { headers: { 'user-agent': 'MyChatBot-KnowledgeIngest/1.0' } });
  if (!res.ok) throw new Error(`Fetch failed ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  const body = await res.text();
  const text = ct.includes('html') ? htmlToText(body) : body;
  return addSource(storeId, { title: title || url, text, url, type: 'url' });
}

function search(storeIds, query, k = 3) {
  const ids = new Set(storeIds || []);
  const docs = [];
  for (const s of R().list('knowledgeSources', (x) => ids.has(x.storeId))) {
    for (const c of s.chunks || []) docs.push({ source: s.title, sourceId: s.id, url: s.url, text: c.text, toks: tokenize(c.text) });
  }
  if (!docs.length) return [];
  const q = [...new Set(tokenize(query))];
  const N = docs.length, avg = docs.reduce((a, d) => a + d.toks.length, 0) / N;
  const df = Object.fromEntries(q.map((t) => [t, docs.filter((d) => d.toks.includes(t)).length]));
  const k1 = 1.4, b = 0.75;
  const scored = docs.map((d) => {
    let score = 0;
    for (const t of q) {
      const tf = d.toks.filter((x) => x === t).length; if (!tf) continue;
      const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * d.toks.length / avg));
    }
    return { ...d, score };
  }).filter((d) => d.score > 0).sort((a, b2) => b2.score - a.score).slice(0, k);
  return scored.map(({ toks, ...r }) => ({ ...r, score: Math.round(r.score * 100) / 100 }));
}

// Extractive answer: the sentences of `text` that best match `query` (used by the mock LLM).
function bestSentences(text, query, n = 2) {
  // prefix matching (first 5 chars) so "cancellation" matches "cancelled"; short heading lines rank lower
  const pre = (w) => w.slice(0, 5);
  const q = new Set(tokenize(query).map(pre));
  const sents = String(text).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 3);
  const scored = sents.map((s, i) => {
    const toks = tokenize(s);
    const hits = new Set(toks.map(pre).filter((t) => q.has(t))).size;
    return { s, i, score: hits * (toks.length < 5 ? 0.4 : 1) };
  }).filter((x) => x.score > 0);
  if (!scored.length) return sents.slice(0, n).join(' ');
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, n).sort((a, b) => a.i - b.i).map((x) => x.s).join(' ');
}

module.exports = { addSource, addUrlSource, search, chunkText, htmlToText, bestSentences, tokenize };
