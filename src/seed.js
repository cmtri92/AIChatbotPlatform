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

// Create the AutoCare demo inside a project
function seedDemo(projectId) {
  const ins = (col, obj, prefix) => store.insert(col, { ...obj, projectId }, prefix);
  const ks = ins('knowledgeStores', { name: 'AutoCare Knowledge Base', description: 'FAQ, prices and policies' }, 'ks');
  knowledge.addSource(ks.id, { title: 'AutoCare FAQ', text: KB });

  const agent = ins('agents', {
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
    }, {
      name: 'autocare', type: 'mcp', description: 'AutoCare workshop systems (recalls, free slots) via MCP',
      config: { url: '{{system.baseUrl}}/mock/mcp', headers: {}, allowedTools: [] },
    }],
    handoverQueue: 'service-advisors',
  }, 'agent');

  const kai = ins('agents', {
    name: 'Kai', role: 'warranty claims specialist for AutoCare',
    persona: 'Calm, precise and empathetic. Explains warranty rules clearly.',
    instructions: 'Help customers with warranty questions and repairs that failed again. Use knowledge_search for the warranty policy (12 months / 20,000 km, invoice number required). If the customer wants to file a claim, tell them to type "warranty claim" to open the claim form. Hand over to a human for disputes.',
    handoffDescription: 'Use for warranty questions, repeat repairs, defective parts and claims.',
    llm: { provider: process.env.DEFAULT_LLM_PROVIDER || 'mock', model: process.env.DEFAULT_LLM_MODEL || '', temperature: 0.2 },
    knowledgeStoreIds: [ks.id], handoverEnabled: true, handoverQueue: 'warranty', maxSteps: 6, memoryWindow: 30, tools: [],
    guardrails: { blockedPhrases: [], blockedMessage: '' },
  }, 'agent');
  store.update('agents', agent.id, { handoffAgentIds: [kai.id] });

  const lex = ins('lexicons', {
    name: 'AutoCare Services & Brands', description: 'Custom slots: SERVICE and CAR_BRAND',
    entries: [
      { keyphrase: 'Oil change', slot: 'SERVICE', synonyms: ['oil', 'oil change', 'thay dầu', 'thay nhớt'] },
      { keyphrase: 'Tire rotation', slot: 'SERVICE', synonyms: ['tire', 'tires', 'tyre', 'tyres', 'tire rotation', 'lốp'] },
      { keyphrase: 'Brake inspection', slot: 'SERVICE', synonyms: ['brake', 'brakes', 'brake check', 'phanh'] },
      { keyphrase: 'General maintenance', slot: 'SERVICE', synonyms: ['maintenance', 'check-up', 'checkup', 'inspection', 'bảo dưỡng'] },
      ...['Toyota', 'Honda', 'Ford', 'Hyundai', 'Kia', 'Mazda', 'VinFast', 'Mercedes', 'BMW', 'Mitsubishi'].map((b) => ({ keyphrase: b, slot: 'CAR_BRAND', synonyms: [] })),
    ],
  }, 'lex');

  const N = (id, type, config, extra = {}) => ({ id, type, label: extra.label || id, config, ...extra });

  // ---- Sub-flow: Booking (slots, profile memory, rich media, code, goal, escalation) ----
  const booking = ins('flows', {
    name: 'Booking', description: 'Books a service appointment. Pre-fills service/date from what the user already said, remembers name/email in the contact profile.',
    startNodeId: 'prefill', lexiconIds: [lex.id], intents: [], nlu: { mode: 'lexical', threshold: 0.4 },
    nodes: [
      N('prefill', 'code', { code: [
        '// Pre-fill from the message that started the booking, e.g. "book an oil change tomorrow"',
        'context.serviceType = input.slots.SERVICE ? input.slots.SERVICE[0] : null;',
        'context.date = input.slots.DATE ? input.slots.DATE[0].start : null;',
        'context.vehicle = input.slots.CAR_BRAND ? input.slots.CAR_BRAND[0] : (profile.vehicle || null);',
      ].join('\n') }, { label: 'Pre-fill slots', next: 'knowName' }),
      N('knowName', 'condition', { left: '{{profile.firstName}}', op: 'exists', right: '' }, { label: 'Known customer?', nextTrue: 'welcomeBack', nextFalse: 'askName' }),
      N('welcomeBack', 'say', { text: 'Welcome back, {{profile.firstName}}! Let\'s get your service booked.' }, { next: 'hasVehicle' }),
      N('askName', 'question', { text: "Great — let's book your service. What's your first name?", type: 'text', saveTo: 'customerName', profileField: 'firstName' }, { label: 'Ask name', next: 'hasVehicle' }),
      N('hasVehicle', 'condition', { left: '{{context.vehicle}}', op: 'exists', right: '' }, { nextTrue: 'hasService', nextFalse: 'askVehicle' }),
      N('askVehicle', 'question', { text: 'Which car is it? (brand, model, year)', type: 'text', saveTo: 'vehicle', profileField: 'vehicle' }, { label: 'Ask vehicle', next: 'hasService' }),
      N('hasService', 'condition', { left: '{{context.serviceType}}', op: 'exists', right: '' }, { nextTrue: 'hasDate', nextFalse: 'askService' }),
      N('askService', 'question', {
        text: 'Which service do you need?', type: 'slot', slot: 'SERVICE', saveTo: 'serviceType', maxAttempts: 3,
        reprompt: 'Please pick one of the services below.',
        richMedia: { type: 'gallery', items: [
          { title: '🛢️ Oil change', subtitle: 'From $49 · 45 min', buttons: [{ title: 'Choose', type: 'postback', payload: 'Oil change' }] },
          { title: '🛞 Tire rotation', subtitle: '$25 · 30 min', buttons: [{ title: 'Choose', type: 'postback', payload: 'Tire rotation' }] },
          { title: '🛑 Brake inspection', subtitle: 'Free with any service', buttons: [{ title: 'Choose', type: 'postback', payload: 'Brake inspection' }] },
          { title: '🔧 General maintenance', subtitle: 'Full check-up', buttons: [{ title: 'Choose', type: 'postback', payload: 'General maintenance' }] },
        ] },
      }, { label: 'Ask service (slot)', next: 'hasDate', nextEscalation: 'escalate' }),
      N('hasDate', 'condition', { left: '{{context.date}}', op: 'exists', right: '' }, { nextTrue: 'hasEmail', nextFalse: 'askDate' }),
      N('askDate', 'question', {
        text: 'Which day works for you?', type: 'date', saveTo: 'date', maxAttempts: 3,
        reprompt: 'Please give me a date — e.g. "tomorrow", "next friday" or 20/12.',
        richMedia: { type: 'datePicker', text: 'Which day works for you?', buttonText: 'Pick a date' },
        quickReplies: ['Tomorrow', 'Next Monday'],
      }, { label: 'Ask date', next: 'hasEmail', nextEscalation: 'escalate' }),
      N('hasEmail', 'condition', { left: '{{profile.email}}', op: 'exists', right: '' }, { nextTrue: 'confirm', nextFalse: 'askEmail' }),
      N('askEmail', 'question', { text: 'What email should I send the confirmation to?', type: 'email', profileField: 'email', maxAttempts: 3, reprompt: "That doesn't look like a valid email — could you check it?" }, { label: 'Ask email', next: 'confirm', nextEscalation: 'escalate' }),
      N('confirm', 'question', { text: 'Please confirm: {{context.serviceType}} for your {{context.vehicle}} on {{context.date}}. I\'ll send the details to {{profile.email}}. Shall I book it?', type: 'yesNo', saveTo: 'confirmed', quickReplies: ['Yes', 'No'], reprompt: 'Please answer yes or no.' }, { label: 'Confirm', next: 'checkConfirm' }),
      N('checkConfirm', 'condition', { left: '{{context.confirmed}}', op: '==', right: 'true' }, { nextTrue: 'book', nextFalse: 'cancelled' }),
      N('book', 'http', { method: 'POST', url: '{{system.baseUrl}}/mock/appointments', saveTo: 'appointment', body: '{"name":"{{profile.firstName}}","vehicle":"{{context.vehicle}}","service":"{{context.serviceType}}","date":"{{context.date}}","email":"{{profile.email}}"}' }, { label: 'Create appointment (API)', next: 'booked', nextError: 'bookFail' }),
      N('booked', 'say', { text: '', richMedia: { type: 'buttons', text: "You're booked ✅ Confirmation number: {{context.appointment.id}}. We've emailed {{profile.email}}.", buttons: [{ title: '📍 Get directions', type: 'url', url: 'https://maps.google.com/?q=Nguyen+Hue+Boulevard' }, { title: '📞 Call us', type: 'phone', payload: '+84000000000' }] } }, { next: 'goalBooked' }),
      N('goalBooked', 'goal', { name: 'appointment_booked' }, { label: 'Goal: booked', next: 'rememberBooking' }),
      N('rememberBooking', 'updateProfile', { field: 'lastAppointment', value: '{{context.appointment.id}}' }, { label: 'Remember booking' }),
      N('cancelled', 'say', { text: "No problem — I haven't booked anything." }),
      N('bookFail', 'say', { text: "Sorry, our booking system isn't responding right now." }, { next: 'escalate' }),
      N('escalate', 'handover', { text: 'Let me get one of our service advisors to help you with the booking.', queue: 'service-advisors', summary: 'Booking help: {{context.serviceType}} / {{context.vehicle}} / {{context.date}}' }, { label: 'Escalate to advisor' }),
    ],
  }, 'flow');

  // ---- Main flow: intents + Lookup, knowledge answers, AI Agent, handover ----
  const flow = ins('flows', {
    name: 'Main — AutoCare', description: 'Greets, routes by intent (NLU), books services via the Booking sub-flow, checks orders, answers FAQs from knowledge, AI Agent fallback, human handover.',
    startNodeId: 'start', lexiconIds: [lex.id], nlu: { mode: 'lexical', threshold: 0.4 },
    intents: [
      { name: 'book_service', examples: ['book a service', 'I want to book an appointment', 'schedule maintenance for my car', 'I need an oil change', 'can I bring my car in', 'make a booking', 'đặt lịch bảo dưỡng'] },
      { name: 'order_status', examples: ['check parts order', 'where is my order', 'track my order', 'order status', 'kiểm tra đơn phụ tùng', 'đơn hàng của tôi đâu'] },
      { name: 'talk_to_human', examples: ['talk to a human', 'I want to speak to an agent', 'real person please', 'customer service representative', 'gặp nhân viên', 'nói chuyện với người thật'] },
      { name: 'ask_question', examples: ['ask a question', 'I have a question', 'đặt câu hỏi', 'tôi có câu hỏi'] },
      { name: 'goodbye', examples: ['bye', 'goodbye', "thanks, that's all", 'see you later', 'tạm biệt', 'cảm ơn, vậy thôi'] },
      { name: 'warranty_claim', examples: ['warranty claim', 'file a warranty claim', 'I want to claim warranty', 'my repair failed again', 'yêu cầu bảo hành', 'bảo hành'] },
    ],
    nodes: [
      N('start', 'condition', { left: '{{context.greeted}}', op: 'exists', right: '' }, { label: 'Greeted already?', nextTrue: 'routeIntent', nextFalse: 'greet' }),
      N('greet', 'say', { text: "Hi! I'm Ava, the virtual assistant for AutoCare Service Center 🚗" }, { next: 'markGreeted' }),
      N('markGreeted', 'setContext', { key: 'greeted', value: 'true' }, { next: 'menu' }),
      N('menu', 'question', { text: 'How can I help you today?', type: 'text', saveTo: 'request', intentAttempt: true, quickReplies: ['Book a service', 'Check parts order', 'Warranty claim', 'Ask a question', 'Talk to a human'] }, { label: 'Main menu', next: 'routeIntent' }),
      N('routeIntent', 'lookup', { value: '{{input.intent}}', cases: [
        { value: 'book_service', next: 'runBooking' }, { value: 'order_status', next: 'askOrder' }, { value: 'talk_to_human', next: 'handover' },
        { value: 'ask_question', next: 'agentIntro' }, { value: 'goodbye', next: 'bye' }, { value: 'warranty_claim', next: 'warrantyForm' },
      ], default: 'faq' }, { label: 'Route by intent' }),
      N('runBooking', 'executeFlow', { flowId: booking.id }, { label: 'Execute Flow: Booking', next: 'anythingElse' }),
      N('askOrder', 'question', { text: "What's your parts order number?", type: 'regex', pattern: '\\d{4,}', saveTo: 'orderNumber', reprompt: 'Order numbers are at least 4 digits — please try again.', maxAttempts: 3 }, { next: 'getOrder', nextEscalation: 'handover' }),
      N('getOrder', 'http', { method: 'GET', url: '{{system.baseUrl}}/mock/orders/{{context.orderNumber}}', saveTo: 'order' }, { label: 'Order API', next: 'orderStatus', nextError: 'orderNotFound' }),
      N('orderStatus', 'say', { text: 'Order {{context.order.id}} is currently: {{context.order.status}} (ETA {{context.order.eta}}).' }, { next: 'anythingElse' }),
      N('orderNotFound', 'say', { text: "I couldn't find that order number." }, { next: 'anythingElse' }),
      N('faq', 'searchExtract', { storeIds: [ks.id], mode: 'extractOutput', agentId: agent.id, topK: 3 }, { label: 'Knowledge answer', next: 'anythingElse', nextNotFound: 'agentDirect' }),
      N('agentIntro', 'aiAgent', { agentId: agent.id, intro: 'Sure — what would you like to know?' }, { label: 'AI Agent (wait)', next: 'anythingElse' }),
      N('agentDirect', 'aiAgent', { agentId: agent.id, useInput: true }, { label: 'AI Agent (use input)', next: 'anythingElse' }),
      N('handover', 'handover', { text: "I'm connecting you with one of our service advisors. Please hold on…", queue: 'service-advisors', summary: 'Request: {{context.request}}' }),
      N('warrantyForm', 'xApp', {
        text: 'Please fill in the warranty claim form 👇', title: 'Warranty claim', buttonText: 'Open claim form', saveTo: 'claim',
        description: 'Tell us about the repair that needs warranty service. We reply within 1 business day.', submitLabel: 'Submit claim', submitText: '📝 Warranty claim form submitted',
        fields: [
          { name: 'fullName', label: 'Full name', type: 'text', required: true, default: '{{profile.firstName}}' },
          { name: 'email', label: 'Email', type: 'email', required: true, default: '{{profile.email}}' },
          { name: 'invoiceNumber', label: 'Original invoice number', type: 'text', required: true, placeholder: 'INV-…' },
          { name: 'vehicle', label: 'Vehicle', type: 'text', default: '{{profile.vehicle}}' },
          { name: 'issue', label: 'What went wrong?', type: 'textarea', required: true },
          { name: 'urgency', label: 'Urgency', type: 'select', options: ['Low', 'Medium', 'High'], default: 'Medium' },
        ],
      }, { label: 'xApp: warranty form', next: 'claimCode' }),
      N('claimCode', 'code', { code: "context.claimId = 'WC-' + Math.floor(100000 + Math.random() * 900000);" }, { label: 'Create claim id', next: 'claimDone' }),
      N('claimDone', 'say', { text: 'Thanks {{context.claim.fullName}}! Your warranty claim {{context.claimId}} has been submitted — our warranty team will contact you at {{context.claim.email}} within 1 business day.' }, { next: 'goalClaim' }),
      N('goalClaim', 'goal', { name: 'warranty_claim_submitted' }, { label: 'Goal: claim', next: 'anythingElse' }),
      N('bye', 'end', { text: 'Thanks for chatting with AutoCare — have a great day! 👋' }),
      N('anythingElse', 'end', { text: 'Anything else I can help with?', quickReplies: ['Book a service', 'Ask a question', 'Talk to a human'] }),
    ],
  }, 'flow');

  const web = ins('endpoints', { name: 'Website Webchat', channel: 'webchat', target: { type: 'flow', id: flow.id }, enabled: true, config: { title: 'AutoCare Assistant', color: '#2563eb', greeting: 'Hi! Ask me anything about your car service.', startMessage: 'hi' } }, 'ep');
  ins('endpoints', { name: 'REST API — Ava', channel: 'rest', target: { type: 'agent', id: agent.id }, enabled: true, config: {} }, 'ep');

  // ---- Vietnamese (vi) localization of node content ----
  const VI = {
    greet: { text: 'Xin chào! Mình là Ava, trợ lý ảo của Trung tâm dịch vụ AutoCare 🚗' },
    menu: { text: 'Mình có thể giúp gì cho bạn hôm nay?', quickReplies: ['Đặt lịch bảo dưỡng', 'Kiểm tra đơn phụ tùng', 'Yêu cầu bảo hành', 'Đặt câu hỏi', 'Gặp nhân viên'] },
    askOrder: { text: 'Mã đơn phụ tùng của bạn là gì?', reprompt: 'Mã đơn gồm ít nhất 4 chữ số — bạn thử lại nhé.' },
    orderStatus: { text: 'Đơn {{context.order.id}} hiện đang: {{context.order.status}} (dự kiến {{context.order.eta}}).' },
    orderNotFound: { text: 'Mình không tìm thấy mã đơn đó.' },
    agentIntro: { intro: 'Dạ, bạn muốn hỏi gì ạ?' },
    handover: { text: 'Mình đang kết nối bạn với cố vấn dịch vụ. Bạn chờ chút nhé…' },
    warrantyForm: { text: 'Bạn vui lòng điền form yêu cầu bảo hành nhé 👇', title: 'Yêu cầu bảo hành', buttonText: 'Mở form bảo hành' },
    claimDone: { text: 'Cảm ơn {{context.claim.fullName}}! Yêu cầu bảo hành {{context.claimId}} đã được gửi — bộ phận bảo hành sẽ liên hệ qua {{context.claim.email}} trong 1 ngày làm việc.' },
    bye: { text: 'Cảm ơn bạn đã trò chuyện với AutoCare — chúc bạn một ngày tốt lành! 👋' },
    anythingElse: { text: 'Mình có thể giúp gì thêm không?', quickReplies: ['Đặt lịch bảo dưỡng', 'Đặt câu hỏi', 'Gặp nhân viên'] },
    // Booking flow
    welcomeBack: { text: 'Chào mừng bạn quay lại, {{profile.firstName}}! Mình đặt lịch cho bạn ngay nhé.' },
    askName: { text: 'Tuyệt — mình đặt lịch cho bạn nhé. Tên của bạn là gì?' },
    askVehicle: { text: 'Xe của bạn là xe gì? (hãng, mẫu, năm)' },
    askService: { text: 'Bạn cần dịch vụ nào?', reprompt: 'Bạn vui lòng chọn một dịch vụ bên dưới nhé.', richMedia: { type: 'gallery', items: [
      { title: '🛢️ Thay dầu', subtitle: 'Từ $49 · 45 phút', buttons: [{ title: 'Chọn', type: 'postback', payload: 'Oil change' }] },
      { title: '🛞 Đảo lốp', subtitle: '$25 · 30 phút', buttons: [{ title: 'Chọn', type: 'postback', payload: 'Tire rotation' }] },
      { title: '🛑 Kiểm tra phanh', subtitle: 'Miễn phí khi làm dịch vụ', buttons: [{ title: 'Chọn', type: 'postback', payload: 'Brake inspection' }] },
      { title: '🔧 Bảo dưỡng tổng quát', subtitle: 'Kiểm tra toàn bộ xe', buttons: [{ title: 'Chọn', type: 'postback', payload: 'General maintenance' }] },
    ] } },
    askDate: { text: 'Bạn muốn hẹn ngày nào?', reprompt: 'Bạn cho mình ngày nhé — ví dụ "ngày mai" hoặc 20/12.', quickReplies: ['Ngày mai', 'Ngày kia'], richMedia: { type: 'datePicker', text: 'Bạn muốn hẹn ngày nào?', buttonText: 'Chọn ngày' } },
    askEmail: { text: 'Bạn cho mình email để gửi xác nhận nhé?', reprompt: 'Email có vẻ chưa đúng — bạn kiểm tra lại giúp mình nhé?' },
    confirm: { text: 'Xác nhận giúp mình: {{context.serviceType}} cho xe {{context.vehicle}} vào ngày {{context.date}}. Chi tiết sẽ gửi tới {{profile.email}}. Mình đặt lịch nhé?', quickReplies: ['Có', 'Không'], reprompt: 'Bạn trả lời có hoặc không giúp mình nhé.' },
    booked: { richMedia: { type: 'buttons', text: 'Đã đặt lịch ✅ Mã xác nhận: {{context.appointment.id}}. Chi tiết đã gửi tới {{profile.email}}.', buttons: [{ title: '📍 Chỉ đường', type: 'url', url: 'https://maps.google.com/?q=Nguyen+Hue+Boulevard' }, { title: '📞 Gọi cho chúng tôi', type: 'phone', payload: '+84000000000' }] } },
    cancelled: { text: 'Không sao — mình chưa đặt lịch gì cả.' },
    bookFail: { text: 'Xin lỗi, hệ thống đặt lịch đang không phản hồi.' },
    escalate: { text: 'Mình sẽ kết nối bạn với cố vấn dịch vụ để hỗ trợ đặt lịch nhé.' },
  };
  for (const f of [flow, booking]) {
    for (const n of f.nodes) if (VI[n.id]) n.config.i18n = { vi: VI[n.id] };
    store.touch(f);
  }
  store.update('projects', projectId, { settings: {
    defaultLocale: 'en', locales: ['en', 'vi'], autoTranslate: false, copilotAgentId: agent.id, translationAgentId: agent.id,
    csat: { enabled: true, question: 'How would you rate your experience today? (1 = poor, 5 = excellent)', thanks: 'Thank you for your feedback! 🙏' },
    queues: ['service-advisors', 'warranty', 'default'],
  } });
  ins('cannedResponses', { title: 'Greeting', shortcut: 'hi', text: 'Hi {{profile.firstName}}, thanks for waiting! I\'m looking at your request now.' }, 'cr');
  ins('cannedResponses', { title: 'Opening hours', shortcut: 'hours', text: 'We are open Monday–Friday 7:30–18:00 and Saturday 8:00–14:00.' }, 'cr');
  ins('cannedResponses', { title: 'Courtesy car', shortcut: 'car', text: 'Courtesy cars are available for services longer than 4 hours — I can reserve one for you.' }, 'cr');
  ins('cannedResponses', { title: 'Closing', shortcut: 'bye', text: 'Is there anything else I can help you with today?' }, 'cr');

  // Regression tests for the Simulator
  const webTarget = { type: 'endpoint', id: web.id };
  ins('simulations', { name: 'Booking — happy path', type: 'script', target: webTarget, steps: [
    { user: 'hi', expect: { contains: 'How can I help' } },
    { user: 'I want to book an appointment', expect: { intent: 'book_service', contains: 'first name' } },
    { user: 'Linh', expect: { contains: 'Which car' } },
    { user: 'Mazda CX-5 2023', expect: { richMedia: 'gallery' } },
    { user: 'Tire rotation', expect: { richMedia: 'datePicker' } },
    { user: 'tomorrow', expect: { contains: 'email' } },
    { user: 'linh@example.com', expect: { contains: 'Tire rotation for your Mazda CX-5 2023' } },
    { user: 'yes', expect: { regex: 'APT-\\d+', richMedia: 'buttons' } },
  ] }, 'sim');
  ins('simulations', { name: 'FAQ answered from knowledge', type: 'script', target: webTarget, steps: [
    { user: 'hi', expect: {} },
    { user: 'what is your cancellation policy', expect: { contains: '24 hours' } },
    { user: 'do you have courtesy cars', expect: { contains: 'Courtesy cars' } },
  ] }, 'sim');
  ins('simulations', { name: 'Escalates after 3 wrong answers', type: 'script', target: webTarget, steps: [
    { user: 'hi', expect: {} },
    { user: 'Book a service', expect: { contains: 'first name' } },
    { user: 'Nam', expect: {} }, { user: 'Kia Morning', expect: { richMedia: 'gallery' } },
    { user: 'banana', expect: { contains: 'pick one' } }, { user: 'apple', expect: { contains: 'pick one' } },
    { user: 'cherry', expect: { status: 'handover' } },
  ] }, 'sim');
  ins('simulations', { name: 'Vietnamese conversation', type: 'script', target: webTarget, steps: [
    { user: 'xin chào', expect: { contains: 'Xin chào! Mình là Ava' } },
    { user: 'Kiểm tra đơn phụ tùng', expect: { intent: 'order_status', contains: 'Mã đơn phụ tùng' } },
    { user: '12345', expect: { contains: 'Đơn 12345 hiện đang' } },
  ] }, 'sim');
  ins('simulations', { name: 'Warranty claim opens the xApp form', type: 'script', target: webTarget, steps: [
    { user: 'hi', expect: {} },
    { user: 'I want to file a warranty claim', expect: { intent: 'warranty_claim', richMedia: 'xapp' } },
  ] }, 'sim');
  ins('simulations', { name: 'Persona: impatient customer wants brakes checked', type: 'persona', target: webTarget, maxTurns: 8,
    persona: 'Busy, slightly impatient car owner, writes short messages, drives a Ford Ranger.',
    mission: 'Book a brake inspection for this Saturday and get a confirmation number.',
    successCriteria: 'The bot confirmed a booking and gave a confirmation number (APT-…).', llmAgentId: agent.id }, 'sim');
  store.flush();
}

function seedIfEmpty() {
  if (!store.isEmpty() || process.env.SKIP_SEED) return;
  const p = store.insert('projects', { name: 'AutoCare Demo', description: 'Automotive service center assistant' }, 'proj');
  seedDemo(p.id);
  console.log('Seeded demo project (AutoCare).');
}

module.exports = { seedIfEmpty, seedDemo };
