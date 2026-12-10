// Multi-language support (Cognigy "Locales"):
//  - every conversation has a locale (from the widget/profile, or detected from the user's text)
//  - node content can be localized per locale via node.config.i18n[locale] = { text, quickReplies, reprompt, richMedia, intro, ... }
//  - optional auto-translation with an LLM for content that has no localized variant
const store = require('../store');
const llm = require('../llm');

const LANG_NAMES = { en: 'English', vi: 'Vietnamese', fr: 'French', de: 'German', es: 'Spanish', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', th: 'Thai', id: 'Indonesian' };
const VI_CHARS = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
// common Vietnamese words (with and without diacritics); \b is ASCII-only in JS, so use explicit boundaries
const VI_WORDS = /(^|[\s,.!?;:])(xin chào|chào|cảm ơn|không|tôi|bạn|được|muốn|vâng|dạ|ạ|nhé|xin chao|cam on|khong|duoc|dat lich|bao duong)(?=$|[\s,.!?;:])/i;

function settingsOf(projectId) {
  const p = store.get('projects', projectId) || {};
  const s = p.settings || {};
  return {
    defaultLocale: s.defaultLocale || 'en',
    locales: s.locales?.length ? s.locales : [s.defaultLocale || 'en'],
    autoTranslate: !!s.autoTranslate,
    translationAgentId: s.translationAgentId || null,
    copilotAgentId: s.copilotAgentId || null,
    csat: { enabled: !!s.csat?.enabled, question: s.csat?.question || 'How would you rate your experience today? (1 = poor, 5 = excellent)', thanks: s.csat?.thanks || 'Thank you for your feedback! 🙏' },
    queues: s.queues?.length ? s.queues : ['default'],
  };
}

// Lightweight detection (no external calls). Extend with an LLM/langdetect lib for more languages.
function detect(text) {
  const t = String(text || '');
  if (VI_CHARS.test(t) || VI_WORDS.test(t)) return 'vi';
  if (/[぀-ヿ]/.test(t)) return 'ja';
  if (/[가-힯]/.test(t)) return 'ko';
  if (/[一-鿿]/.test(t)) return 'zh';
  if (/[฀-๿]/.test(t)) return 'th';
  // English only with real cue words — names, brands and codes ("Toyota Vios", "INV-12") stay neutral
  if (/(^|[\s,.!?])(the|and|is|are|i|i'm|you|my|me|what|when|where|how|can|could|please|want|need|have|do|does|book|hello|hi|hey|thanks|thank|yes|no|help|with|for|to)(?=$|[\s,.!?])/i.test(t)) return 'en';
  return null;
}

// Decide the conversation locale for this message
function resolveLocale(conversation, text, data) {
  const s = settingsOf(conversation.projectId);
  const supported = (l) => (l && s.locales.includes(l) ? l : null);
  const requested = supported(String(data?.locale || '').slice(0, 2).toLowerCase());
  if (requested) return (conversation.locale = requested);
  const detected = supported(detect(text));
  const words = String(text || '').trim().split(/\s+/).length;
  if (!conversation.locale) conversation.locale = detected || s.defaultLocale;
  else if (detected && detected !== conversation.locale && (words >= 2 || detected !== 'en')) conversation.locale = detected;
  return conversation.locale;
}

// Merge localized variant of a node config
function localize(config, locale) {
  const v = config?.i18n?.[locale];
  return v ? { ...config, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x != null && !(Array.isArray(x) && !x.length))) } : config;
}

const cache = new Map();
async function translate(text, toLocale, projectId, fromLocale) {
  if (!text || !toLocale) return text;
  const s = settingsOf(projectId);
  const agent = s.translationAgentId ? store.get('agents', s.translationAgentId) : null;
  if (llm.resolve(agent?.llm).provider === 'mock') return text; // no real LLM configured
  const key = `${fromLocale || '*'}>${toLocale}|${text}`;
  if (cache.has(key)) return cache.get(key);
  const r = await llm.chat(agent?.llm || {}, { temperature: 0, maxTokens: 600, messages: [
    { role: 'system', content: `Translate the user's text to ${LANG_NAMES[toLocale] || toLocale}. Keep emojis, numbers, codes, URLs and {{placeholders}} unchanged. Reply with the translation only.` },
    { role: 'user', content: text },
  ] });
  const out = (r.content || '').trim() || text;
  if (cache.size > 5000) cache.clear();
  cache.set(key, out);
  return out;
}

module.exports = { settingsOf, detect, resolveLocale, localize, translate, LANG_NAMES };
