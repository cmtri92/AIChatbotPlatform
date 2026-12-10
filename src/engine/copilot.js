// Agent Copilot for human agents in the Live Inbox: case summary + suggested reply grounded in knowledge.
const store = require('../store');
const llm = require('../llm');
const knowledge = require('../knowledge');
const i18n = require('./i18n');

function copilotAgent(projectId) {
  const s = i18n.settingsOf(projectId);
  return (s.copilotAgentId && store.get('agents', s.copilotAgentId)) || store.list('agents', (a) => a.projectId === projectId)[0] || null;
}
const transcript = (conv, n = 30) => conv.messages.filter((m) => ['user', 'bot', 'liveAgent'].includes(m.role)).slice(-n)
  .map((m) => `${m.role === 'user' ? 'Customer' : m.role === 'liveAgent' ? 'Agent' : 'Bot'}: ${m.text}`).join('\n');

async function summarize(conv) {
  const agent = copilotAgent(conv.projectId);
  if (llm.resolve(agent?.llm).provider === 'mock') {
    // extractive fallback (no LLM configured)
    const asks = conv.messages.filter((m) => m.role === 'user' && (m.text || '').split(/\s+/).length > 2).slice(-3).map((m) => `“${m.text}”`);
    const ctx = Object.entries(conv.context || {}).filter(([k, v]) => !['greeted'].includes(k) && v != null && typeof v !== 'object').slice(0, 8).map(([k, v]) => `${k}: ${v}`);
    return [conv.handover?.reason ? `Reason: ${conv.handover.reason}.` : '', asks.length ? `Customer asked: ${asks.join(' · ')}.` : '', ctx.length ? `Known: ${ctx.join(', ')}.` : ''].filter(Boolean).join(' ') || 'No details yet.';
  }
  const r = await llm.chat(agent.llm, { temperature: 0.2, maxTokens: 250, messages: [
    { role: 'system', content: 'Summarize this customer-service conversation for a human agent taking over. 2–4 short bullet points: the customer\'s goal, what was already done/collected, what is still open. Be factual.' },
    { role: 'user', content: `Context: ${JSON.stringify(conv.context).slice(0, 1500)}\n\nTranscript:\n${transcript(conv)}` },
  ] });
  return (r.content || '').trim();
}

async function suggest(conv) {
  const agent = copilotAgent(conv.projectId);
  const lastUser = [...conv.messages].reverse().find((m) => m.role === 'user')?.text || '';
  const storeIds = agent?.knowledgeStoreIds?.length ? agent.knowledgeStoreIds : store.list('knowledgeStores', (k) => k.projectId === conv.projectId).map((k) => k.id);
  const hits = knowledge.search(storeIds, lastUser, 3);
  const sources = [...new Map(hits.map((h) => [h.sourceId, { title: h.source, url: h.url }])).values()];
  const name = store.get('profiles', conv.profileId)?.data?.firstName;
  if (llm.resolve(agent?.llm).provider === 'mock') {
    const fact = hits.length ? knowledge.bestSentences(hits[0].text, lastUser, 2) : '';
    return { suggestion: `${name ? `Hi ${name}, ` : 'Hi, '}thanks for your patience. ${fact || "Let me look into that for you right away."}`.trim(), sources };
  }
  const r = await llm.chat(agent.llm, { temperature: 0.4, maxTokens: 300, messages: [
    { role: 'system', content: `You draft replies for a human customer-service agent. Write the next reply to the customer: friendly, concise, accurate. Use ONLY the knowledge below for facts; if it is not covered, say you will check. Reply in the customer's language${conv.locale ? ` (${i18n.LANG_NAMES[conv.locale] || conv.locale})` : ''}.${name ? ` Customer's first name: ${name}.` : ''}\n\nKnowledge:\n${hits.map((h, i) => `[${i + 1}] ${h.text}`).join('\n\n') || '(none)'}` },
    { role: 'user', content: transcript(conv) },
  ] });
  return { suggestion: (r.content || '').trim(), sources };
}

module.exports = { summarize, suggest };
