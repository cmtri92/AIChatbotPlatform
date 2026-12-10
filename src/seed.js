// Demo project created on first start: an automotive service-center assistant.
const store = require('./store');
const knowledge = require('./knowledge');

const KB = `AutoCare Service Center — Opening hours
We are open Monday to Friday 7:30–18:00 and Saturday 8:00–14:00. We are closed on Sundays and public holidays.

Location and parking
AutoCare is located at 120 Nguyen Hue Boulevard. Free customer parking is available behind the building. A free shuttle runs within 5 km while your car is serviced.

Oil change
A standard oil change takes about 45 minutes and costs from $49 including filter. Synthetic oil starts at $79. We recommend an oil change every 10,000 km or 12 months.

Tire services
Tire rotation costs $25 and takes 30 minutes. Wheel alignment costs $89. Seasonal tire storage is $60 per season.

Brake inspection
Brake inspections are free with any service. Brake pad replacement starts at $149 per axle including labour.

Warranty
All repairs come with a 12-month / 20,000 km warranty on parts and labour. Warranty claims require the original invoice number.

Cancellation policy
Appointments can be cancelled or rescheduled free of charge up to 24 hours in advance. Late cancellations may incur a $20 fee.

Payment
We accept cash, all major credit cards, bank transfer and mobile wallets. Fleet customers can pay monthly by invoice.

Courtesy car
Courtesy cars are available for services longer than 4 hours and must be reserved in advance. A valid driving licence is required.`;

function seedIfEmpty() {
  if (!store.isEmpty() || process.env.SKIP_SEED) return;
  const ks = store.insert('knowledgeStores', { name: 'AutoCare Knowledge Base', description: 'FAQ, prices and policies' }, 'ks');
  knowledge.addSource(ks.id, { title: 'AutoCare FAQ', text: KB });

  const agent = store.insert('agents', {
    name: 'Ava', role: 'customer service agent for AutoCare Service Center',
    persona: 'Warm, concise and professional. Uses the customer\'s name when known. Never pushy.',
    instructions: [
      'Answer questions about services, prices, hours and policies using knowledge_search.',
      'If the customer wants to book a service, collect make/model, service type and preferred date, then call exit_agent so the booking flow can take over.',
      'Hand over to a human if the customer is upset, asks for a person, or asks about something you cannot resolve.',
    ].join('\n'),
    llm: { provider: process.env.DEFAULT_LLM_PROVIDER || 'mock', model: process.env.DEFAULT_LLM_MODEL || '', temperature: 0.3 },
    knowledgeStoreIds: [ks.id], handoverEnabled: true, maxSteps: 6, memoryWindow: 30,
    guardrails: { blockedPhrases: [], blockedMessage: "Sorry, I can't help with that topic." },
    tools: [{
      name: 'check_order_status', type: 'http', description: 'Look up the status of a parts order by order number',
      parameters: { type: 'object', properties: { orderNumber: { type: 'string', description: 'Numeric order number' } }, required: ['orderNumber'] },
      config: { method: 'GET', url: '{{system.baseUrl}}/mock/orders/{{args.orderNumber}}' },
    }],
  }, 'agent');

  const N = (id, type, config, extra = {}) => ({ id, type, label: extra.label || id, config, ...extra });
  const flow = store.insert('flows', {
    name: 'Main — AutoCare', description: 'Greets, routes by intent, books services, checks orders, answers FAQs via AI Agent, hands over to humans.',
    startNodeId: 'start',
    nodes: [
      N('start', 'condition', { left: '{{context.greeted}}', op: 'exists', right: '' }, { nextTrue: 'route', nextFalse: 'greet' }),
      N('greet', 'say', { text: "Hi! I'm Ava, the virtual assistant for AutoCare Service Center 🚗" }, { next: 'markGreeted' }),
      N('markGreeted', 'setContext', { key: 'greeted', value: 'true' }, { next: 'menu' }),
      N('menu', 'question', { text: 'How can I help you today?', saveTo: 'request', validation: 'text', quickReplies: ['Book a service', 'Check parts order', 'Ask a question', 'Talk to a human'] }, { next: 'route' }),
      N('route', 'llmRouter', {
        agentId: agent.id,
        routes: [
          { label: 'book_service', examples: 'book appointment schedule service oil change maintenance repair', next: 'askName' },
          { label: 'order_status', examples: 'order parts status track delivery', next: 'askOrder' },
          { label: 'human', examples: 'human agent person representative talk', next: 'handover' },
          { label: 'question', examples: 'ask question', next: 'agentIntro' },
        ],
        fallback: 'agentDirect',
      }),
      N('askName', 'question', { text: "Great — let's book your service. What's your name?", saveTo: 'customerName' }, { next: 'askVehicle' }),
      N('askVehicle', 'question', { text: 'Thanks {{context.customerName}}! Which vehicle is it? (make, model, year)', saveTo: 'vehicle' }, { next: 'askService' }),
      N('askService', 'question', { text: 'What service do you need?', saveTo: 'serviceType', quickReplies: ['Oil change', 'Tire rotation', 'Brake inspection', 'General maintenance'] }, { next: 'askDate' }),
      N('askDate', 'question', { text: 'Which date works for you? (YYYY-MM-DD)', saveTo: 'date', validation: 'regex', pattern: '^\\d{4}-\\d{2}-\\d{2}$', reprompt: 'Please enter the date as YYYY-MM-DD, for example 2026-12-20.' }, { next: 'askEmail' }),
      N('askEmail', 'question', { text: 'And your email for the confirmation?', saveTo: 'email', validation: 'email', reprompt: "That doesn't look like a valid email — could you check it?" }, { next: 'confirm' }),
      N('confirm', 'question', { text: 'Please confirm: {{context.serviceType}} for {{context.vehicle}} on {{context.date}}. Shall I book it?', saveTo: 'confirmed', validation: 'yesno', quickReplies: ['Yes', 'No'], reprompt: 'Please answer yes or no.' }, { next: 'checkConfirm' }),
      N('checkConfirm', 'condition', { left: '{{context.confirmed}}', op: '==', right: 'true' }, { nextTrue: 'book', nextFalse: 'cancelled' }),
      N('book', 'http', { method: 'POST', url: '{{system.baseUrl}}/mock/appointments', saveTo: 'appointment', body: '{"name":"{{context.customerName}}","vehicle":"{{context.vehicle}}","service":"{{context.serviceType}}","date":"{{context.date}}","email":"{{context.email}}"}' }, { next: 'booked', nextError: 'bookFail' }),
      N('booked', 'say', { text: "You're booked ✅ Confirmation number: {{context.appointment.id}}. We've sent the details to {{context.email}}." }, { next: 'anythingElse' }),
      N('bookFail', 'say', { text: "Sorry, our booking system isn't responding right now." }, { next: 'handover' }),
      N('cancelled', 'say', { text: "No problem — I haven't booked anything." }, { next: 'anythingElse' }),
      N('askOrder', 'question', { text: "What's your parts order number?", saveTo: 'orderNumber', validation: 'regex', pattern: '^\\d{4,}$', reprompt: 'Order numbers are at least 4 digits — please try again.' }, { next: 'getOrder' }),
      N('getOrder', 'http', { method: 'GET', url: '{{system.baseUrl}}/mock/orders/{{context.orderNumber}}', saveTo: 'order' }, { next: 'orderStatus', nextError: 'orderNotFound' }),
      N('orderStatus', 'say', { text: 'Order {{context.order.id}} is currently: {{context.order.status}} (ETA {{context.order.eta}}).' }, { next: 'anythingElse' }),
      N('orderNotFound', 'say', { text: "I couldn't find that order number." }, { next: 'anythingElse' }),
      N('agentIntro', 'aiAgent', { agentId: agent.id, intro: 'Sure — what would you like to know?' }, { next: 'anythingElse' }),
      N('agentDirect', 'aiAgent', { agentId: agent.id, useInput: true }, { next: 'anythingElse' }),
      N('handover', 'handover', { text: "I'm connecting you with one of our service advisors. Please hold on…", queue: 'service-advisors', summary: 'Request: {{context.request}}' }),
      N('anythingElse', 'end', { text: 'Anything else I can help with?', quickReplies: ['Book a service', 'Ask a question', 'Talk to a human'] }),
    ],
  }, 'flow');

  store.insert('endpoints', { name: 'Website Webchat', channel: 'webchat', target: { type: 'flow', id: flow.id }, enabled: true, config: { title: 'AutoCare Assistant', color: '#2563eb', greeting: 'Hi! Ask me anything about your car service.', startMessage: 'hi' } }, 'ep');
  store.insert('endpoints', { name: 'REST API — Ava', channel: 'rest', target: { type: 'agent', id: agent.id }, enabled: true, config: {} }, 'ep');
  store.flush();
  console.log('Seeded demo project (AutoCare).');
}

module.exports = { seedIfEmpty };
