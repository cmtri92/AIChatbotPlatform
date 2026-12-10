# MyChatBot — Agentic Conversational AI Platform

A self-hosted platform, similar in spirit to Cognigy, for **building, deploying and managing conversational AI agents** across webchat and digital customer-service channels. It has no build step and only one runtime dependency (Express).

![Flow editor](docs/flow-editor.png)

## What's inside

| Area | Capabilities |
|---|---|
| **AI Agents** | Persona, role and job instructions. Agentic tool-calling loop (multi-step). Custom HTTP tools. Built-in tools: `knowledge_search`, `update_context`, `handover_to_human`, `exit_agent`. Guardrails (blocked phrases). Per-agent conversation memory. |
| **LLM gateway** | OpenAI, Azure OpenAI, any OpenAI-compatible server (vLLM, LiteLLM, Ollama, Groq…), Anthropic Claude, plus an offline **mock** provider so everything runs without API keys. |
| **Flows** | Visual graph + node editor. Node types: `say`, `question` (with validation: text/email/number/yes-no/regex and re-prompts), `condition`, `setContext`, `http`, `llmRouter` (LLM intent routing), `aiAgent` (hand control to an AI Agent until it exits), `handover`, `end`. Quick replies. `{{context.x}}` templating. |
| **Knowledge AI** | Knowledge stores. Ingest text, files or web URLs. Paragraph-aware chunking and BM25 retrieval (RAG), with a retrieval test bench. |
| **Endpoints (channels)** | **Webchat** (embeddable widget with realtime SSE, quick replies and session persistence), **REST**, **generic webhook** (sync or async callback), **Telegram**, **WhatsApp Cloud API**. |
| **Live Inbox** | Human handover, realtime agent inbox, accept, reply, return to bot, close. Agent replies are delivered back on the original channel. |
| **Manage** | Dashboard (conversations, containment rate, handovers, channels, intents), conversation transcripts with context and execution trace, snapshots (version and roll back), project export/import, playground with live trace. |

## Quick start

```bash
npm install
npm start            # http://localhost:3000  (console token: admin)
npm test             # 20 end-to-end checks with the mock LLM
```

- **Console:** http://localhost:3000. Sign in with `ADMIN_TOKEN` (default `admin`).
- **Webchat demo site:** http://localhost:3000/webchat/demo.html

On first start, a demo project is seeded: **AutoCare Service Center**. It includes the AI Agent *Ava*, a knowledge base, a main flow (greeting, intent routing, service booking via HTTP, parts-order lookup, FAQ answers from the AI Agent, and human handover), a webchat endpoint and a REST endpoint.

### Use a real LLM

```bash
cp .env.example .env
# set DEFAULT_LLM_PROVIDER=openai and OPENAI_API_KEY=sk-...   (or anthropic + ANTHROPIC_API_KEY)
```

You can also set the provider per agent in **AI Agents → LLM**. Store keys in environment variables and reference them by name (`apiKeyEnv`).

## Deploy from GitHub and open it on the web

GitHub Pages only serves static files. This platform needs a running Node.js server for the chat engine, live inbox and webhooks, so it is deployed from this repo to a Node host.

### Option A — Render (public URL, free tier)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/cmtri92/AIChatbotPlatform)

1. Click the button and sign in to Render with GitHub. Render reads `render.yaml` from the repo.
2. When asked, enter an **ADMIN_TOKEN**. This is your console password; choose a strong one. API keys are optional.
3. Click **Apply**. After the build finishes, open `https://<service-name>.onrender.com` and sign in with your token.
   - Webchat demo: `https://<service-name>.onrender.com/webchat/demo.html`
4. Every push to `main` redeploys automatically.

> **Free plan limits:** the service sleeps after 15 minutes without traffic, and the first visit afterwards takes about a minute to wake it. The free filesystem is temporary, so agents, flows and conversations reset to the demo project on every restart or redeploy. Use **Snapshots → Export** to keep your work, and import it again after a restart. For permanent data, switch to a paid instance and attach a disk with `DATA_FILE=/var/data/db.json`, or move storage to Postgres (see the roadmap below).

### Option B — GitHub Codespaces (runs inside GitHub, for development)

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/cmtri92/AIChatbotPlatform)

The dev container installs dependencies and runs `npm start`, then opens the console in a browser tab (token `admin`). Forwarded ports are private to your GitHub account by default. To let other people test the webchat, set port 3000 to **Public** in the *Ports* tab. A codespace stops when idle, so this option is for building and demos, not for 24/7 hosting.

### Continuous integration

`.github/workflows/ci.yml` runs the end-to-end test suite on every push and pull request.

### Docker

```bash
cp .env.example .env && docker compose up -d --build
```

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

### Template variables

The following can be used in flow texts, HTTP nodes and tools:

- `{{context.*}}`: the conversation context (answers, API results)
- `{{input.text}}`: the current user message
- `{{user.id}}` and `{{conversation.id}}` / `{{conversation.channel}}`
- `{{system.baseUrl}}` (this server, internal), `{{system.publicUrl}}` and `{{system.now}}`
- `{{args.*}}`: tool arguments (in agent tools only)

## Management API

All routes are under `/api` and need `Authorization: Bearer $ADMIN_TOKEN`. Use them for CI/CD.

`agents`, `flows`, `endpoints` and `knowledgeStores` support standard CRUD (`GET/POST /x`, `GET/PUT/DELETE /x/:id`). Other routes:

- `POST /knowledgeStores/:id/sources` `{title, text | url}` and `POST /knowledgeStores/:id/search`
- `GET /conversations?status=&channel=&q=`, plus `POST /conversations/:id/{reply|takeover|release|close}`
- `POST /playground` `{target:{type,id}, sessionId, text}`
- `GET /analytics?days=14`
- `GET/POST /snapshots`, `POST /snapshots/:id/restore`, `GET /export`, `POST /import`
- `GET /events` (SSE stream)

## Production roadmap

These were left out on purpose so the code stays small, and are the natural next steps:

- **Storage:** move `store.js` to PostgreSQL (with pgvector for embedding-based RAG) and `bus.js` to Redis, so you can run several instances.
- **Security:** per-user accounts and roles (RBAC), multiple projects/tenants, encrypted secrets, rate limiting on `/ep/*`, and PII masking in transcripts.
- **Lifecycle:** separate draft and published versions per endpoint, plus automated regression tests (simulated conversations).
- **Channels:** Facebook Messenger, Microsoft Teams, Slack, email, and handover to Zendesk, Salesforce or Genesys.
- **LLM:** streaming responses, token and cost analytics, LLM fallback chains, and embeddings-based retrieval.
