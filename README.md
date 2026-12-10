# MyChatBot — Agentic Conversational AI Platform

A self-hosted platform, similar in spirit to Cognigy, for **building, deploying and managing conversational AI agents** across webchat and digital customer-service channels. It has no build step and only one runtime dependency (Express).

![Flow editor](docs/flow-editor.png)

## What's inside

| Area | Capabilities |
|---|---|
| **AI Agents** | Persona, role and job instructions. Agentic tool-calling loop (multi-step). Custom HTTP tools and **MCP servers**: every tool of a Model Context Protocol server (Streamable HTTP) becomes an agent tool. **AI-to-AI handover**: an agent passes the conversation to a specialist agent along with a handover note, and the specialist keeps it. Built-in tools: `knowledge_search`, `update_context`, `handover_to_human`, `handover_to_agent`, `exit_agent`. Guardrails (blocked phrases). Per-agent conversation memory. |
| **LLM gateway** | OpenAI, Azure OpenAI, any OpenAI-compatible server (vLLM, LiteLLM, Ollama, Groq…), Anthropic Claude, plus an offline **mock** provider so everything runs without API keys. |
| **Flows** | Cognigy-style vertical flow chart with "+" insertion and a node editor panel. 18 node types (see [Node reference](#node-reference)): Say with rich media, Question (12 answer types with re-prompts and escalation), If, Lookup, Go To, Execute Flow (sub-flows), Code (JavaScript), Add to Context, Update Profile, Goal, HTTP Request, AI Agent, LLM Prompt, AI Router, Search Extract Output, Sleep, Handover, End. |
| **NLU** | Per-flow **intents** with example sentences (lexical or LLM classifier, with a test bench). **Lexicons** for custom slots (keyphrases and synonyms). **System slots:** DATE (understands "tomorrow", "next friday", 20/12, "ngày mai"), TIME, NUMBER, EMAIL, PHONE, URL. Available as `{{input.intent}}` and `{{input.slots.X}}`. |
| **Contact Profiles** | Persistent memory per user across conversations (`{{profile.x}}`). Filled by Question nodes or Update Profile nodes, visible to AI Agents, and editable or erasable in the console. |
| **Knowledge AI** | Knowledge stores. Ingest text, files or web URLs. Paragraph-aware chunking and BM25 retrieval (RAG), with a retrieval test bench. |
| **Endpoints (channels)** | **Webchat**: embeddable widget with realtime updates, quick replies, buttons, galleries, lists, images, a date picker, xApps, knowledge sources and session persistence. Also **REST**, **generic webhook** (sync or async callback), **Telegram**, **WhatsApp Cloud API**, **Facebook Messenger** (signed webhooks, generic and button templates), **Zalo OA** (OA API v3, signature check) and **Microsoft Teams** (Bot Framework JWT verification, hero cards and carousels). Rich messages are mapped to each platform, with a text fallback. |
| **Live Inbox** | Human handover into **queues** with All / Unassigned / Mine views, waiting time and assignment. An **AI Copilot** writes a case summary at handover and **suggests replies** grounded in the knowledge base. **Canned responses** (type `/` in the reply box). **Internal notes** the customer never sees. A **CSAT survey** (1–5) after an agent closes the chat, with per-agent CSAT in Insights. Agent replies are delivered on the customer's original channel. |
| **Multi-language** | Each project has supported languages. The customer's language is detected from their messages or set with `data-lang` on the widget. Every text in a node can be translated (language tabs in the node editor). Optional LLM **auto-translation** covers untranslated content and intent matching. AI Agents always reply in the customer's language. |
| **xApps** | Mini-apps that open from the chat: a **form builder** (text, email, number, date, select, checkbox…) or your own **HTML** that calls `XApp.submit({...})`. The submitted data goes into the flow (`{{context.claim.email}}`). Links are one-time and expire, pages are sandboxed, and data is validated on the server. They open in an overlay in the webchat, or as a link on other channels. |
| **Projects** | Several bots or brands in one installation, each with its own agents, flows, NLU, knowledge, endpoints, conversations, profiles, analytics and tests. Create a project empty or from the demo, and copy between projects with export/import (ids are remapped). |
| **Users & roles** | Email/password login (scrypt hashes, signed session tokens). Four roles: **admin** (everything), **builder** (build and deploy), **agent** (live inbox), **viewer** (read-only). Changing a role or password signs that user out everywhere. Full **audit log** of who changed what. |
| **Releases (draft vs live)** | **Publish** freezes the current draft into a snapshot and deploys it to endpoints. Customers keep getting that version while you keep editing. Each endpoint shows whether it runs the *live draft* or a release, and you can roll back by deploying an older snapshot. |
| **Simulator** | Regression tests. **Scripted** tests check every step (reply contains, intent, rich media, status, regex). **LLM persona** tests have an AI customer with a mission and an AI judge. You can turn any real conversation into a test with one click, run all tests at once, see run history, and wire it into CI (`POST /api/simulations/run-all`). |
| **Insights** | Goal completion, NLU recognition rate and containment. **Flow path analytics** show how many conversations reached each node and where customers dropped off, either as a table or as badges on the flow chart. The **intent trainer** lists messages the NLU didn't understand; assign each to an intent in one click or ignore it. |
| **Manage** | Dashboard (conversations, containment rate, handovers, channels, top intents, **goals reached**, profiles). Transcripts with the detected intent and slots per message, plus context and execution trace. Snapshots (version and roll back), project export/import, and a playground with live NLU and trace. |

## Quick start

```bash
npm install
npm start            # http://localhost:3000  (console token: admin)
npm test             # 55 end-to-end checks with the mock LLM
```

- **Console:** http://localhost:3000. Sign in as `admin@mychatbot.local`. The password comes from `ADMIN_PASSWORD`, then `ADMIN_TOKEN`, and defaults to `admin`; change it from the user menu (bottom left).
- **Webchat demo site:** http://localhost:3000/webchat/demo.html

On first start, a demo project is seeded: **AutoCare Service Center**. It includes:

- a **Main** flow that routes by intent (Lookup) to booking, order status, knowledge answers with sources, the AI Agent *Ava*, and human handover;
- a **Booking** sub-flow that pre-fills the service, date and car from the first message using slots and a Code node, remembers returning customers in their contact profile, shows a service gallery and a date picker, books through an HTTP API, records the `appointment_booked` goal, and escalates to a human after 3 invalid answers;
- a lexicon, a knowledge base, a webchat endpoint and a REST endpoint.

Try it: *"I need an oil change tomorrow"*. Then come back later as the same user and notice that it remembers you. More to try:

- *"Warranty claim"* opens an **xApp** claim form.
- `demo.html?lang=vi`, or writing *"xin chào"*, switches to **Vietnamese**.
- On the REST endpoint, *"check recalls for VIN 1HGCM82633A004352"* uses the demo **MCP server**, and *"my repair failed again, is it covered by warranty?"* makes Ava **hand over to Kai**, the warranty specialist agent.
- *"Talk to a human"* sends you to the **Live Inbox**, with a Copilot summary, suggested replies and canned responses. Closing the chat triggers a CSAT survey.

### Use a real LLM

```bash
cp .env.example .env
# set DEFAULT_LLM_PROVIDER=openai and OPENAI_API_KEY=sk-...   (or anthropic + ANTHROPIC_API_KEY)
```

You can also set the provider per agent in **AI Agents → LLM**. Store keys in environment variables and reference them by name (`apiKeyEnv`).

### Docker

```bash
cp .env.example .env          # set ADMIN_TOKEN, ADMIN_PASSWORD, SESSION_SECRET, POSTGRES_PASSWORD (+ LLM key)
docker compose up -d --build  # app + PostgreSQL + Redis → http://localhost:3000

# public domain with automatic HTTPS, load-balanced over 3 app instances (set DOMAIN and PUBLIC_URL in .env)
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build --scale mychatbot=3

# single container with a JSON file instead of a database (demos)
docker compose -f docker-compose.lite.yml up -d --build
```

📘 **Full guide:** [docs/DEPLOY-DOCKER.md](docs/DEPLOY-DOCKER.md) covers setups, HTTPS, scaling, managed databases, backups and restore, moving from JSON to PostgreSQL, updates, settings and troubleshooting.

## Deploying to channels

| Channel | Inbound URL | Notes |
|---|---|---|
| Webchat | `<script src="{PUBLIC_URL}/webchat/widget.js" data-endpoint="ep_…" async></script>` | JS API: `MyChatBot.open()`, `.send(text)`, `.resetSession()` |
| REST | `POST /ep/{id}/message` `{userId, text}` → `{outputs[]}` | Poll `GET /ep/{id}/sessions/{sessionId}/messages?since=` for live-agent replies |
| Webhook | `POST /ep/{id}/webhook` `{sessionId, text}` | With `callbackUrl` set, replies are POSTed asynchronously; optional `x-webhook-secret` |
| Telegram | `POST /ep/{id}/telegram` | `setWebhook` to this URL; optional secret token |
| WhatsApp | `GET/POST /ep/{id}/whatsapp` | Meta Cloud API; verify token + access token + phone number ID |
| Messenger | `GET/POST /ep/{id}/messenger` | Page access token; app secret verifies `X-Hub-Signature-256` |
| Zalo OA | `POST /ep/{id}/zalo` | OA access token; app ID + OA secret key verify `X-ZEvent-Signature` |
| Microsoft Teams | `POST /ep/{id}/teams` | Azure Bot messaging endpoint; app ID / password (+ tenant ID) |

## Architecture

```
 Channels (webchat · REST · webhook · Telegram · WhatsApp)
        │  /ep/:endpointId/...
        ▼
 Conversation orchestrator ──► Live Inbox (handover/human)  ◄── Console (SSE)
        │ status = bot
        ▼
 Flow engine ──► nodes (say/question/condition/http/llmRouter/…)
        │ aiAgent node / agent endpoint
        ▼
 Agent runner (tool-calling loop) ──► Tools (HTTP · knowledge_search · handover · exit)
        │
        ▼
 LLM gateway (OpenAI · Azure · OpenAI-compatible · Anthropic · mock)
```

```
src/
  server.js              Express app, static console + widget, demo mock APIs
  store.js               Document store: in-memory working set, write-through persistence, change tracking
  persistence/           Backends: json.js (file, default) and postgres.js (JSONB documents, auto-migrations)
  cluster.js             Redis: cross-instance events, change propagation, conversation locks, rate limits
  bus.js                 In-process event bus + SSE helper (bridged across instances by cluster.js)
  seed.js                Demo project
  llm/index.js           Provider adapters, tool-calling normalisation, intent classifier
  engine/
    conversation.js      Inbound routing, transcripts, handover, live-agent actions
    flowEngine.js        Flow graph executor
    agentRunner.js       Agentic loop, guardrails, memory window
    tools.js             Tool registry (HTTP + built-ins)
    scope.js             Template variables: context, input, user, conversation, system
  knowledge/index.js     Chunking, URL ingestion, BM25 search
  channels/index.js      Channel adapters (inbound routes + outbound delivery)
  routes/api.js          Management API (/api/*, Bearer ADMIN_TOKEN)
public/console/          Management console SPA
public/webchat/          Embeddable widget + demo page
test/smoke.js            End-to-end tests
```

## Node reference

The design is modelled on Cognigy.AI. Every text field supports `{{templates}}`.

| Group | Node | What it does | Exits |
|---|---|---|---|
| Basic | **xApp** | Opens a form or HTML mini-app and waits for the submitted data (stored in context) | next, escalate |
| | **Say** | Sends text, quick replies and rich media (`buttons`, `gallery`, `list`, `image`, `datePicker`) | next |
| | **Question** | Asks and waits. Types: `text`, `yesNo`, `number`, `date`, `time`, `email`, `phone`, `url`, `slot`, `intent`, `regex`, `llm` (LLM entity extraction). Stores the answer in context and/or the contact profile, re-prompts invalid answers, and can escalate after N attempts | next, escalate |
| | **End** | Closing message. By default the next message starts in the endpoint's main flow again | — |
| | **Sleep** | Pause (max 5 s) | next |
| Logic | **If** | Compares values (`==`, `!=`, `>`, `<`, `contains`, `exists`, `empty`, `matches` …) | then, else |
| | **Lookup** | Switch on a value, usually `{{input.intent}}`, with one exit per case | cases, default |
| | **Go To** | Jumps to another flow or node, then continues or waits for input | — |
| | **Execute Flow** | Runs another flow as a sub-flow, then returns here | next |
| | **Code** | Async JavaScript with `input`, `context`, `profile`, `actions.output()`, `actions.setNext()` and `actions.log()` | next, error |
| Data | **Add to Context** | Sets, appends to or removes a context value | next |
| | **Update Profile** | Writes a contact-profile field | next |
| | **Goal** | Records a business goal for analytics (counted once per conversation) | next |
| Services | **HTTP Request** | Calls an API and stores the response in context | next, error |
| AI | **AI Agent** | Gives control to an AI Agent (tools, knowledge, memory) until it calls `exit_agent` | next |
| | **LLM Prompt** | Free-form prompt. Sends the result to the user and/or stores it (optionally as parsed JSON) | next, error |
| | **AI Router** | LLM-based routing between labelled routes | routes, fallback |
| | **Search Extract Output** | Knowledge search. Modes: `search` (store hits), `extract` (store the answer) or `extractOutput` (answer the user with sources) | next, not found |
| Handover | **Handover to Agent** | Moves the conversation to the Live Inbox with a case summary | — |

### Template variables

- `{{input.text}}`, `{{input.intent}}`, `{{input.intentScore}}`, `{{input.slots.DATE[0].start}}`, `{{input.slots.SERVICE[0]}}`, `{{input.result}}` (the last validated question answer)
- `{{context.*}}`: conversation memory (answers, API results)
- `{{profile.*}}`: the contact profile, kept across conversations
- `{{user.id}}`, `{{conversation.id}}`, `{{conversation.channel}}`
- `{{system.baseUrl}}`, `{{system.now}}`
- `{{args.*}}`: tool arguments (in AI Agent tools only)

## Management API

All routes are under `/api`. Authenticate with `Authorization: Bearer <token>`. The token is either a session token from `POST /api/auth/login {email, password}`, or `ADMIN_TOKEN` as an admin API key for CI/CD. Choose the project with the `x-project-id` header; without it, the first project is used.

```bash
# CI: run the whole regression suite against the current project
curl -s -X POST $URL/api/simulations/run-all -H "authorization: Bearer $ADMIN_TOKEN" -H "x-project-id: $PROJECT" | jq '.failed + .errors'
```

`agents`, `flows`, `endpoints` and `knowledgeStores` support standard CRUD (`GET/POST /x`, `GET/PUT/DELETE /x/:id`). Other routes:

- `POST /knowledgeStores/:id/sources` `{title, text | url}` and `POST /knowledgeStores/:id/search`
- `lexicons` CRUD, `POST /flows/:id/nlu` `{text}` (test intents and slots), and `GET/PUT/DELETE /profiles/:id`
- `GET /conversations?status=&channel=&q=`, plus `POST /conversations/:id/{reply|takeover|release|close}`
- `POST /playground` `{target:{type,id}, sessionId, text}`
- `GET /analytics?days=14`, `GET /insights/flows/:id` (path analytics), `GET /insights/unrecognized`, and `POST /flows/:id/intents/:name/examples` (intent trainer)
- `POST /publish {name, endpointIds[]}`, plus `snapshotId` on endpoints (deploy a release, or `""` for the live draft)
- `simulations` CRUD, `POST /simulations/:id/run`, `POST /simulations/run-all`, `POST /simulations/from-conversation`, `GET /simulations/:id/runs`
- `projects` CRUD (admin), `users` CRUD (admin), `GET /audit` (admin), `GET /auth/me`, `POST /auth/password`
- `GET/PUT /settings` (languages, copilot, CSAT, queues) and `cannedResponses` CRUD
- Inbox: `GET /conversations?queue=&assignee=me|unassigned`, plus `POST /conversations/:id/{assign|note|copilot/suggest|copilot/summary}`
- `GET/POST /snapshots`, `POST /snapshots/:id/restore`, `GET /export`, `POST /import`
- `GET /events` (SSE stream)

## Production architecture

| Concern | How it is handled |
|---|---|
| **Storage** | `DATABASE_URL` set → **PostgreSQL** (JSONB documents, automatic schema migrations under an advisory lock). Not set → JSON file. Each instance keeps a working copy in memory and writes changes through in batches (~150 ms). A periodic full diff catches any untracked change. |
| **Scaling** | `REDIS_URL` set → any number of identical instances. Redis carries realtime events between instances (webchat streams, live inbox) and tells instances when another one saved a row. Conversations are processed under a **per-conversation lock**, so concurrent messages are never lost. First-start seeding happens once. |
| **Availability** | `/health` (liveness) and `/ready` (database and Redis) for orchestrators and load balancers. Graceful shutdown on `SIGTERM`: stop accepting, flush writes, close connections. |
| **Security** | Rate limits (endpoints, login, xApp submit) shared across instances. CSP and `X-Frame-Options` on the console, `nosniff`, optional HSTS, and a trusted-proxy setup for real client IPs. Sandboxed xApps. RBAC, an audit log and revocable sessions. |
| **Data lifecycle** | Optional conversation retention (`CONVERSATION_RETENTION_DAYS`) and expired-xApp cleanup, run on one instance. Backups with `pg_dump`, plus a JSON → PostgreSQL migration script. |

Tests:

```bash
npm test                                   # 55 end-to-end checks (JSON file, or PostgreSQL with TEST_DATABASE_URL)
TEST_DATABASE_URL=postgres://… REDIS_URL=redis://… npm test            # same suite on PostgreSQL + Redis
TEST_DATABASE_URL=postgres://… REDIS_URL=redis://… npm run test:cluster # 2 live instances sharing PostgreSQL + Redis
```

## Roadmap

- **LLM:** streaming responses, token and cost analytics, fallback chains, and embedding-based retrieval (pgvector).
- **Channels:** Slack, email, and handover to Zendesk, Salesforce or Genesys.
- **Scale beyond memory:** query conversations straight from PostgreSQL for very large histories, and encrypt secrets at rest.
