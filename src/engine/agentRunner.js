// Agentic loop: LLM reasons, calls tools, observes results, replies.
const llm = require('../llm');
const { buildTools } = require('./tools');

function systemPrompt(agent, conversation, inFlow) {
  return [
    `You are ${agent.name}${agent.role ? `, ${agent.role}` : ''}.`,
    agent.persona ? `Persona and tone: ${agent.persona}` : '',
    agent.instructions ? `Job instructions:\n${agent.instructions}` : '',
    `You are chatting with a customer on the "${conversation.channel}" channel. Keep replies short, clear and friendly; use plain text suitable for chat.`,
    'Never invent facts about the company — use knowledge_search or other tools, and say so if you cannot find the answer.',
    inFlow ? "When the user's request is complete, or they want something outside your job, call exit_agent." : '',
    `Known conversation context (JSON): ${JSON.stringify(conversation.context).slice(0, 2000)}`,
    conversation.profileId ? `Contact profile (JSON): ${JSON.stringify(require('../store').get('profiles', conversation.profileId)?.data || {}).slice(0, 1000)}` : '',
    `Current time: ${new Date().toISOString()}`,
  ].filter(Boolean).join('\n\n');
}

function windowed(history, n) {
  let h = history.slice(-n);
  while (h.length && h[0].role !== 'user') h = h.slice(1); // never start mid tool-exchange
  return h;
}

function checkGuardrails(agent, text) {
  const blocked = (agent.guardrails?.blockedPhrases || []).filter(Boolean);
  const hit = blocked.find((p) => text.toLowerCase().includes(String(p).toLowerCase()));
  return hit ? (agent.guardrails?.blockedMessage || "Sorry, I can't help with that topic.") : null;
}

/**
 * @returns {Promise<{outputs: string[], control: null|{type, reason?, summary?}, trace: object[]}>}
 */
async function runAgent({ agent, conversation, userText, inFlow = false }) {
  conversation.agentMemory ||= {};
  const history = (conversation.agentMemory[agent.id] ||= []);
  const trace = [];
  const blocked = checkGuardrails(agent, userText || '');
  if (blocked) return { outputs: [blocked], control: null, trace: [{ type: 'guardrail', text: userText }] };

  history.push({ role: 'user', content: userText });
  let tools = buildTools(agent, { inFlow });
  const ctx = { conversation, userText, agent };
  const outputs = [];
  let control = null;
  const maxSteps = agent.maxSteps || 6;

  for (let step = 0; step < maxSteps; step++) {
    const res = await llm.chat(agent.llm, {
      messages: [{ role: 'system', content: systemPrompt(agent, conversation, inFlow) }, ...windowed(history, agent.memoryWindow || 30)],
      tools: tools.map((t) => t.schema),
      temperature: agent.llm?.temperature,
    });
    history.push({ role: 'assistant', content: res.content || '', toolCalls: res.toolCalls || [] });
    if (res.content?.trim()) outputs.push(res.content.trim());
    if (!res.toolCalls?.length) break;

    for (const tc of res.toolCalls) {
      const tool = tools.find((t) => t.schema.name === tc.name);
      let result;
      const started = Date.now();
      try { result = tool ? await tool.run(tc.arguments || {}, ctx) : { error: `Unknown tool ${tc.name}` }; }
      catch (e) { result = { error: e.message }; }
      if (result && result.__control) { control = result.__control; result = result.result; }
      const content = typeof result === 'string' ? result : JSON.stringify(result);
      history.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content });
      trace.push({ type: 'tool', agentId: agent.id, tool: tc.name, args: tc.arguments, result: content.slice(0, 1000), ms: Date.now() - started });
    }
    if (control) tools = []; // give the model one final turn to write a closing message
  }
  if (history.length > 200) history.splice(0, history.length - 200);
  return { outputs, control, trace };
}

module.exports = { runAgent };
