// NLU — Cognigy-style input enrichment, run on every user message:
//   input.intent / input.intentScore  – best matching intent of the active flow
//   input.slots                       – lexicon keyphrases + system slots
//     (DATE, TIME, NUMBER, EMAIL, URL, PHONE)
const store = require('../store');
const llm = require('../llm');
const { R } = require('../engine/resolver');

// ---------- tokenization ----------
const STOP = new Set('a an the and or of to in on at for is are be i me my you your we our it this that can could would please do does just'.split(' '));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '') || w;
const tokens = (s) => String(s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w)).map(stem);

function cosine(a, b) {
  const fa = {}, fb = {};
  a.forEach((t) => (fa[t] = (fa[t] || 0) + 1)); b.forEach((t) => (fb[t] = (fb[t] || 0) + 1));
  let dot = 0; for (const t in fa) if (fb[t]) dot += fa[t] * fb[t];
  const na = Math.sqrt(Object.values(fa).reduce((x, v) => x + v * v, 0)), nb = Math.sqrt(Object.values(fb).reduce((x, v) => x + v * v, 0));
  return na && nb ? dot / (na * nb) : 0;
}

// ---------- intents ----------
// Words that belong to detected slots (dates, numbers, lexicon values) are ignored when
// scoring intents, on both the message and the examples — like slot-annotated training data.
function slotWords(text, lexiconIds) {
  const matched = [];
  lexiconSlots(text, lexiconIds, matched);
  const sys = systemSlots(text);
  for (const d of sys.DATE || []) matched.push(d.text);
  for (const d of sys.TIME || []) matched.push(d.text);
  for (const k of ['EMAIL', 'URL', 'NUMBER', 'PHONE']) for (const v of sys[k] || []) matched.push(String(v));
  return new Set(matched.flatMap((m) => tokens(m)));
}
function intentTokens(text, lexiconIds) {
  const all = tokens(text);
  const drop = slotWords(text, lexiconIds);
  const kept = all.filter((t) => !drop.has(t));
  const out = kept.length ? kept : all;
  out.stripped = kept.length > 0 && kept.length < all.length; // slot words were removed
  return out;
}
const exampleCache = new Map();
function exampleTokens(ex, lexiconIds) {
  const key = `${R().snapshotId || 'live'}|${(lexiconIds || []).join(',')}|${ex}`;
  if (!exampleCache.has(key)) { if (exampleCache.size > 5000) exampleCache.clear(); exampleCache.set(key, intentTokens(ex, lexiconIds)); }
  return exampleCache.get(key);
}

function lexicalIntent(text, intents, lexiconIds) {
  const t = intentTokens(text, lexiconIds);
  const norm = String(text).trim().toLowerCase();
  let best = { intent: null, score: 0 };
  for (const it of intents) {
    const bag = [];
    for (const ex of it.examples || []) {
      const et = exampleTokens(ex, lexiconIds); bag.push(...new Set(et));
      let s = ex.trim().toLowerCase() === norm ? 1 : cosine(t, et);
      // one shared word between two multi-word sentences is weak evidence
      if (s < 1 && t.length >= 2 && et.length >= 2 && new Set(t.filter((x) => et.includes(x))).size < 2) s *= 0.6;
      if (s > best.score) best = { intent: it.name, score: s };
    }
    // the intent as a whole (union of its examples) catches paraphrases
    // the intent as a whole counts only when at least 2 words overlap (one shared word is too weak)
    const bagSet = new Set(bag);
    if (new Set(t.filter((x) => bagSet.has(x))).size >= 2) {
      const s2 = 0.9 * cosine(t, [...bagSet]);
      if (s2 > best.score) best = { intent: it.name, score: s2 };
    }
  }
  // a single meaningful word is weak evidence unless it exactly matches an example
  if (t.length < 2 && !t.stripped && best.score < 1) best.score = Math.min(best.score, 0.3);
  return best;
}

async function matchIntent(text, flow) {
  const intents = (flow?.intents || []).filter((i) => i.name && i.examples?.length);
  if (!intents.length || !text) return { intent: null, score: 0 };
  const threshold = flow.nlu?.threshold ?? 0.4;
  if (flow.nlu?.mode === 'llm') {
    try {
      const agent = flow.nlu.agentId ? R().get('agents', flow.nlu.agentId) : null;
      const label = await llm.classify(agent?.llm || {}, text, intents.map((i) => ({ label: i.name, examples: i.examples.slice(0, 5).join('; ') })));
      if (label) return { intent: label, score: 1 };
    } catch (e) { /* fall back to lexical */ }
  }
  const r = lexicalIntent(text, intents, flow.lexiconIds);
  return r.score >= threshold ? { intent: r.intent, score: Math.round(r.score * 100) / 100 } : { intent: null, score: Math.round(r.score * 100) / 100 };
}

// ---------- system slots ----------
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const VI_WEEKDAYS = { 'chủ nhật': 0, 'thứ 2': 1, 'thứ hai': 1, 'thứ 3': 2, 'thứ ba': 2, 'thứ 4': 3, 'thứ tư': 3, 'thứ 5': 4, 'thứ năm': 4, 'thứ 6': 5, 'thứ sáu': 5, 'thứ 7': 6, 'thứ bảy': 6 };

function validDate(y, m, d) { const x = new Date(y, m - 1, d); return x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d ? x : null; }

function parseDates(text, now = new Date()) {
  const t = text.toLowerCase();
  const out = [];
  const push = (d, raw) => { if (d) out.push({ start: iso(d), text: raw }); };
  let m;
  const reIso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
  while ((m = reIso.exec(t))) push(validDate(+m[1], +m[2], +m[3]), m[0]);
  const reDmy = /\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/g; // day-first (VN/EU)
  while ((m = reDmy.exec(t))) {
    let y = m[3] ? +m[3] : now.getFullYear(); if (y < 100) y += 2000;
    let d = validDate(y, +m[2], +m[1]);
    if (d && !m[3] && d < addDays(now, -1)) d = validDate(y + 1, +m[2], +m[1]);
    push(d, m[0]);
  }
  const reMon = new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS.join('|')})[a-z]*|(${MONTHS.join('|')})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?)(?:,?\\s+(\\d{4}))?\\b`, 'g');
  while ((m = reMon.exec(t))) {
    const day = +(m[1] || m[4]), mon = MONTHS.indexOf(m[2] || m[3]) + 1;
    let y = m[5] ? +m[5] : now.getFullYear();
    let d = validDate(y, mon, day);
    if (d && !m[5] && d < addDays(now, -1)) d = validDate(y + 1, mon, day);
    push(d, m[0]);
  }
  if (/\b(today|now)\b|hôm nay/.test(t)) push(now, 'today');
  if (/\bday after tomorrow\b|ngày kia/.test(t)) push(addDays(now, 2), 'day after tomorrow');
  else if (/\btomorrow\b|ngày mai/.test(t)) push(addDays(now, 1), 'tomorrow');
  if ((m = /\bin (\d{1,3}) (day|week)s?\b/.exec(t))) push(addDays(now, +m[1] * (m[2] === 'week' ? 7 : 1)), m[0]);
  if (/\bnext week\b|tuần sau/.test(t)) push(addDays(now, 7), 'next week');
  const wd = WEEKDAYS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  const viWd = Object.keys(VI_WEEKDAYS).find((k) => t.includes(k));
  const target = wd >= 0 ? wd : viWd ? VI_WEEKDAYS[viWd] : -1;
  if (target >= 0) {
    let diff = (target - now.getDay() + 7) % 7; if (diff === 0) diff = 7;
    if (/\bnext\s+[a-z]+day\b/.test(t)) diff += 7; // "next friday" = friday of next week
    const nextWd = wd >= 0 && new RegExp(`\\bnext\\s+${WEEKDAYS[wd]}\\b`).test(t);
    push(addDays(now, diff), wd >= 0 ? (nextWd ? `next ${WEEKDAYS[wd]}` : WEEKDAYS[wd]) : viWd);
  }
  const seen = new Set();
  return out.filter((d) => (seen.has(d.start) ? false : seen.add(d.start)));
}

function parseTimes(text) {
  const out = []; let m;
  const re = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|h|giờ)?\b/gi;
  while ((m = re.exec(text))) {
    if (!m[2] && !m[3]) continue;
    let h = +m[1]; const min = m[2] ? +m[2] : 0; const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) continue;
    out.push({ time: `${pad(h)}:${pad(min)}`, text: m[0] });
  }
  return out;
}

function systemSlots(text) {
  const s = {};
  const dates = parseDates(text);
  // remove date-looking text so it is not re-read as phone numbers / numbers
  const rest = text.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, ' ');
  const add = (k, v) => { if (v?.length) s[k] = v; };
  add('DATE', dates);
  add('TIME', parseTimes(text));
  add('EMAIL', text.match(/[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}/gi));
  add('URL', text.match(/https?:\/\/[^\s]+/gi));
  add('PHONE', (rest.match(/\+?\d[\d\s.-]{7,}\d/g) || []).map((p) => p.replace(/[\s.-]/g, '')));
  add('NUMBER', (rest.replace(/[^\s@]+@[^\s@]+/g, ' ').match(/-?\d+(?:[.,]\d+)?/g) || []).map((n) => Number(n.replace(',', '.'))));
  return s;
}

// ---------- lexicons (custom slots) ----------
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function lexiconSlots(text, lexiconIds, matched) {
  const s = {};
  const t = ` ${text.toLowerCase()} `;
  for (const lex of R().list('lexicons', (l) => (lexiconIds || []).includes(l.id))) {
    for (const e of lex.entries || []) {
      if (!e.keyphrase || !e.slot) continue;
      const phrases = [e.keyphrase, ...(e.synonyms || [])].filter(Boolean).sort((a, b) => b.length - a.length);
      const hit = phrases.find((p) => new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(p.toLowerCase())}([^\\p{L}\\p{N}]|$)`, 'u').test(t));
      if (hit) {
        if (matched) matched.push(hit);
        (s[e.slot] ||= []);
        if (!s[e.slot].includes(e.keyphrase)) s[e.slot].push(e.keyphrase);
      }
    }
  }
  return s;
}

/** Enrich an input for the given flow: returns { text, intent, intentScore, slots } */
async function analyze(text, flow) {
  const t = String(text || '');
  const { intent, score } = await matchIntent(t, flow);
  return { text: t, intent, intentScore: score, slots: { ...systemSlots(t), ...lexiconSlots(t, flow?.lexiconIds) } };
}

module.exports = { analyze, matchIntent, systemSlots, parseDates, parseTimes, lexiconSlots, tokens };
