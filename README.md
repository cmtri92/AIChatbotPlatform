# MyChatBot — Agentic Conversational AI Platform

A self-hosted platform, similar in spirit to Cognigy, for **building, deploying and managing conversational AI agents** across webchat and digital customer-service channels. It has no build step and only one runtime dependency (Express).

![Flow editor](docs/flow-editor.png)

## What's inside

| Area | Capabilities |
|---|---|
| **AI Agents** | Persona, role and job instructions. Agentic tool-calling loop (multi-step). Custom HTTP tools. Built-in tools: `knowledge_search`, `update_context`, `handover_to_human`, `exit_agent`. Guardrails (blocked phrases). Per-agent conversation memory. |
| **LLM gateway** | OpenAI, Azure OpenAI, any OpenAI-compatible server (vLLM, LiteLLM, Ollama, Groq…), Anthropic Claude, plus an offline **mock** provider so everything runs without API keys. |
| **Flows** | Cognigy-style vertical flow chart with "+" insertion and a node editor panel. 18 node types (see [Node reference](#node-reference)): Say with rich media, Question (12 answer types with re-prompts and escalation), If, Lookup, Go To, Execute Flow (sub-flows), Code (JavaScript), Add to Context, Update Profile, Goal, HTTP Request, AI Agent, LLM Prompt, AI Router, Search Extract Output, Sleep, Handover, End. |
| **NLU** | Per-flow **intents** with example sentences (lexical or LLM classifier, with a test bench). **Lexicons** for custom slots (keyphrases and synonyms). **System slots:** DATE (understands "tomorrow", "next friday", 20/12, "ngày mai"), TIME, NUMBER, EMAIL, PHONE, URL. Available as `{{input.intent}}` and `{{input.slots.X}}`. |
| **Contact Profiles** | Persistent memory per user across conversations (`{{profile.x}}`). Filled by Question nodes or Update Profile nodes, visible to AI Agents, and editable or erasable in the console. |
| **Knowledge AI** | Knowledge stores. Ingest text, files or web URLs. Paragraph-aware chunking and BM25 retrieval (RAG), with a retrieval test bench. |
| **Endpoints (channels)** | **Webchat**: embeddable widget with realtime updates, quick replies, buttons, galleries, lists, images, a date picker, knowledge sources and session persistence. Also **REST**, **generic webhook** (sync or async callback), **Telegram** and **WhatsApp Cloud API**. Rich messages fall back to text on text-only channels. |
| **Live Inbox** | Human handover, realtime agent inbox, accept, reply, return to bot, close. Agent replies are delivered back on the original channel. |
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
npm test             # 43 end-to-end checks with the mock LLM
```

- **Console:** http://localhost:3000. Sign in as `admin@mychatbot.local`. The password comes from `ADMIN_PASSWORD`, then `ADMIN_TOKEN`, and defaults to `admin`; change it from the user menu (bottom left).
- **Webchat demo site:** http://localhost:3000/webchat/demo.html

On first start, a demo project is seeded: **AutoCare Service Center**. It includes:

- a **Main** flow that routes by intent (Lookup) to booking, order status, knowledge answers with sources, the AI Agent *Ava*, and human handover;
- a **Booking** sub-flow that pre-fills the service, date and car from the first message using slots and a Code node, remembers returning customers in their contact profile, shows a service gallery and a date picker, books through an HTTP API, records the `appointment_booked` goal, and escalates to a human after 3 invalid answers;
- a lexicon, a knowledge base, a webchat endpoint and a REST endpoint.

Try it: *"I need an oil change tomorrow"*. Then come back later as the same user and notice that it remembers you.

### Use a real LLM

```bash
cp .env.example .env
# set DEFAULT_LLM_PROVIDER=openai and OPENAI_API_KEY=sk-...   (or anthropic + ANTHROPIC_API_KEY)
```

You can also set the provider per agent in **AI Agents → LLM**. Store keys in environment variables and reference them by name (`apiKeyEnv`).

### Docker

```bash
cp .env.example .env          # set ADMIN_TOKEN (required) and your LLM key
docker compose up -d --build  # http://localhost:3000

# with automatic HTTPS on your domain (set DOMAIN and PUBLIC_URL in .env)
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
```

📘 **Full guide:** [docs/DEPLOY-DOCKER.md](docs/DEPLOY-DOCKER.md) covers VPS setup, HTTPS with Caddy or Nginx, backups and restore, updates, the GitHub Container Registry and troubleshooting.

## Deploying to channels

| Channel | Inbound URL | Notes |
|---|---|---|
| Webchat | `<script src="{PUBLIC_URL}/webchat/widget.js" data-endpoint="ep_…" async></script>` | JS API: `MyChatBot.open()`, `.send(text)`, `.resetSession()` |
| REST | `POST /ep/{id}/message` `{userId, text}` → `{outputs[]}` | Poll `GET /ep/{id}/sessions/{sessionId}/messages?since=` for live-agent replies |
| Webhook | `POST /ep/{id}/webhook` `{sessionId, text}` | With `callbackUrl` set, replies are POSTed asynchronously; optional `x-webhook-secret` |
| Telegram | `POST /ep/{id}/telegram` | `setWebhook` to this URL; optional secret token |
| WhatsApp | `GET/POST /ep/{id}/whatsapp` | Meta Cloud API; verify token + access token + phone number ID |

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
  store.js               JSON document store (single swap point for Postgres/Mongo)
  bus.js                 Event bus + SSE helper (swap for Redis pub/sub to scale out)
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
| Basic | **Say** | Sends text, quick replies and rich media (`buttons`, `gallery`, `list`, `image`, `datePicker`) | next |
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
- `GET/POST /snapshots`, `POST /snapshots/:id/restore`, `GET /export`, `POST /import`
- `GET /events` (SSE stream)

## Production roadmap

These were left out on purpose so the code stays small, and are the natural next steps:

- **Storage:** move `store.js` to PostgreSQL (with pgvector for embedding-based RAG) and `bus.js` to Redis, so you can run several instances.
- **Security:** per-user accounts and roles (RBAC), multiple projects/tenants, encrypted secrets, rate limiting on `/ep/*`, and PII masking in transcripts.
- **Lifecycle:** separate draft and published versions per endpoint, plus automated regression tests (simulated conversations).
- **Channels:** Facebook Messenger, Microsoft Teams, Slack, email, and handover to Zendesk, Salesforce or Genesys.
- **LLM:** streaming responses, token and cost analytics, LLM fallback chains, and embeddings-based retrieval.
