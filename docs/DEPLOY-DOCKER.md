# Deploying MyChatBot with Docker

This guide runs the whole platform with Docker on any machine: your laptop, a VPS (DigitalOcean, Vultr, AWS Lightsail, Azure VM, Viettel/FPT Cloud, …) or an on-premise server. It covers the production stack (PostgreSQL + Redis), HTTPS, scaling to several instances, backups and upgrades.

## Choose a setup

| Setup | Compose file | Storage | Instances | Use it for |
|---|---|---|---|---|
| **Production** (recommended) | `docker-compose.yml` | PostgreSQL | 1 | Real traffic on one server |
| **Production + HTTPS / scaled** | `docker-compose.yml` + `docker-compose.https.yml` | PostgreSQL + Redis | 1…N behind Caddy | Public domain, high availability, more throughput |
| **Lite** | `docker-compose.lite.yml` | JSON file in a volume | 1 | Demos, testing, very small installs |

How the pieces work together:

```
             ┌──────────── Caddy (HTTPS, load balancer, sticky cookie) ────────────┐
             ▼                          ▼                          ▼
      mychatbot #1               mychatbot #2               mychatbot #3      ← stateless app containers
             │  \_______________________│_________________________/  │
             ▼                          ▼                             ▼
        PostgreSQL  (all data: agents, flows, conversations, profiles…)   Redis (events, locks, rate limits)
```

- **PostgreSQL** holds everything. Each app instance keeps a working copy in memory and writes changes through to the database within ~150 ms.
- **Redis** connects the instances:
  - Realtime events (webchat replies, the live inbox) reach every instance.
  - When one instance saves a change, the others reload it.
  - A conversation is processed by one instance at a time.
  - Rate limits are shared.
- Thanks to this, **any instance can serve any request**. The Caddy sticky cookie only keeps a browser's live stream on one instance, for efficiency.

Files:

| File | Purpose |
|---|---|
| `Dockerfile` | Production image: Node 22 Alpine, non-root user, health check |
| `docker-compose.yml` | App + PostgreSQL 16 + Redis 7, with health checks and persistent volumes |
| `docker-compose.https.yml` | Add-on: Caddy with automatic Let's Encrypt HTTPS and load balancing over all app containers |
| `docker-compose.lite.yml` | Single container with a JSON file (no database) |
| `deploy/Caddyfile` | Caddy config: dynamic upstreams, sticky sessions, streaming without buffering |
| `scripts/migrate-json-to-postgres.js` | Moves a Lite/JSON installation into PostgreSQL |

---

## 1. Prerequisites

- Docker Engine 24+ with the Compose plugin (`docker compose version`)
- Production stack: 2 GB RAM and 2 vCPU are comfortable for a start. Lite runs in 512 MB.
- For HTTPS: a domain name, and ports **80** and **443** open on the server

Install Docker on a fresh Ubuntu server:

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker
```

## 2. Get the code and configure

```bash
git clone https://github.com/cmtri92/AIChatbotPlatform.git
cd AIChatbotPlatform
cp .env.example .env
```

Edit `.env` (Windows: `copy .env.example .env` and `notepad .env`). Required for the production stack:

```ini
ADMIN_TOKEN=<random>          # admin API key for scripts/CI
ADMIN_PASSWORD=<strong>       # first login: admin@mychatbot.local
SESSION_SECRET=<random>       # signs login sessions (must be the same for all instances)
POSTGRES_PASSWORD=<random>    # password of the bundled PostgreSQL
PUBLIC_URL=http://localhost:3000   # your public URL, e.g. https://chat.example.com
DEFAULT_LLM_PROVIDER=mock     # or openai / anthropic / azureOpenAI / openaiCompatible
OPENAI_API_KEY=               # if you use OpenAI
```

Generate random values with `openssl rand -hex 32`. Any characters are allowed. Put each comment on its own line (never after a value), and don't use quotes. On Windows PowerShell, use `-join ((48..57)+(97..122) | Get-Random -Count 32 | % {[char]$_})`.

> Compose refuses to start when a required value is missing, which protects you from running with default passwords. Keep `.env` out of git; it is already in `.gitignore` and `.dockerignore`.

## 3. Start the production stack

```bash
docker compose up -d --build
docker compose ps            # all three services should show "healthy"
docker compose logs -f mychatbot
```

The log should show `Storage: postgres · cluster mode (Redis)`. Then open:

- Console: `http://<server-ip>:3000` (sign in as `admin@mychatbot.local` with `ADMIN_PASSWORD`)
- Webchat demo: `http://<server-ip>:3000/webchat/demo.html` (add `?lang=vi` for Vietnamese)
- Health: `/health` (process is up) and `/ready` (database and Redis reachable; use this one for load balancers)

To use a different host port, set `HOST_PORT=8080` in `.env`.

## 4. HTTPS on your domain, and scaling

1. Point the domain's DNS **A record** (e.g. `chat.example.com`) at the server.
2. Add these lines to `.env`:
   ```ini
   DOMAIN=chat.example.com
   PUBLIC_URL=https://chat.example.com
   ```
3. Start with the HTTPS add-on. `--scale` sets how many app instances run:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build --scale mychatbot=3
   ```

Caddy obtains and renews the certificate and balances traffic over every `mychatbot` container. It discovers them through Docker DNS every 5 seconds, so you can change the number at any time with the same command and a new `--scale` value. With the add-on, app containers are only reachable through Caddy.

- **Load balancing without TLS** (for example when TLS terminates at a cloud load balancer): set `DOMAIN=:80`.
- **Already using Nginx?** Proxy to the app containers and turn buffering off for realtime events:
  ```nginx
  location / {
    proxy_pass http://127.0.0.1:3000;   # or an upstream {} block with several instances
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;                # required for webchat / live inbox (Server-Sent Events)
    proxy_read_timeout 1h;
  }
  ```

## 5. Lite mode (single container, no database)

```bash
docker compose -f docker-compose.lite.yml up -d --build
```

Data is stored in `/data/db.json` inside the `mychatbot-data` volume. Lite needs only `ADMIN_TOKEN` in `.env`. It **cannot** run more than one instance; move to PostgreSQL when you need that (section 8).

## 6. Managed PostgreSQL / Redis (RDS, Azure Database, Supabase, Upstash…)

Run only the app image and point it at your services:

```bash
docker build -t mychatbot .
docker run -d --name mychatbot --restart unless-stopped -p 3000:3000 --env-file .env \
  -e DATABASE_URL='postgres://user:pass@db.example.com:5432/mychatbot?sslmode=require' \
  -e REDIS_URL='rediss://default:pass@redis.example.com:6380' \
  mychatbot
```

Set `PGSSL=true` if your provider requires TLS but the URL has no `sslmode`. The schema is created and migrated automatically on start. Only one instance migrates at a time, protected by a PostgreSQL advisory lock.

## 7. Backups and restore

**PostgreSQL** (everything except Redis's temporary data):

```bash
# Back up
docker compose exec -T postgres pg_dump -U mychatbot -Fc mychatbot > backup-$(date +%F).dump

# Restore into the running stack (stop the app first so it doesn't write meanwhile)
docker compose stop mychatbot
docker compose exec -T postgres pg_restore -U mychatbot -d mychatbot --clean --if-exists < backup-2026-12-10.dump
docker compose start mychatbot
```

On Windows cmd, use a fixed file name instead of `$(date +%F)`.

You can also export only the bot configuration (no conversations) with **Console → Snapshots & Releases → Export**.

Redis holds only transient data (locks, rate-limit counters, event fan-out), so it does not need backups.

> `docker compose down -v` **deletes the volumes, including the database**. Use `docker compose down` without `-v`.

## 8. Moving a Lite/JSON installation to PostgreSQL

```bash
# 1. copy the JSON database out of the lite container
docker compose -f docker-compose.lite.yml cp mychatbot:/data/db.json ./db.json
docker compose -f docker-compose.lite.yml down

# 2. start the production stack, then import
docker compose up -d --build
docker compose cp ./db.json mychatbot:/tmp/db.json
docker compose exec mychatbot node scripts/migrate-json-to-postgres.js /tmp/db.json --force
docker compose restart mychatbot
```

Use `--force` because the first start of the production stack has already created the demo project. Imported rows with the same ids are overwritten.

## 9. Updating

```bash
git pull
docker compose up -d --build                     # add -f docker-compose.https.yml --scale mychatbot=N if you use them
docker image prune -f
```

Database migrations run automatically. Before a big update, take a backup (section 7) and a snapshot in the console. Instances shut down gracefully: on `SIGTERM` they stop accepting requests, write pending changes and close their connections.

## 10. Production settings

| Variable | Default | Meaning |
|---|---|---|
| `RATE_LIMIT_ENDPOINT_PER_MIN` | `120` | Messages per minute per client IP and endpoint (`0` = off) |
| `RATE_LIMIT_LOGIN_PER_5MIN` | `10` | Login attempts per 5 minutes per IP |
| `CONVERSATION_RETENTION_DAYS` | `0` | Delete inactive conversations older than N days (`0` = keep forever) |
| `HSTS` | `true` with the HTTPS add-on | Send `Strict-Transport-Security` |
| `TRUST_PROXY` | private networks | Which proxies may set `X-Forwarded-For` |
| `PG_POOL_SIZE` | `10` | PostgreSQL connections per instance |
| `SESSION_HOURS` | `12` | Login session length |

Each instance keeps the working data set in memory and loads it at start. This suits typical deployments: thousands of conversations a day, kept for months. For very large histories, set `CONVERSATION_RETENTION_DAYS` and give the containers enough memory (about 1 GB per 50,000 stored conversations is a reasonable rule of thumb).

## 11. Troubleshooting

| Symptom | Fix |
|---|---|
| `required variable … is missing a value` | Set that variable in `.env` |
| App shows `Restarting (1)` | Run `docker compose logs mychatbot --tail 30`. The last lines start with `Startup failed:` and say what is wrong |
| `password authentication failed for user "mychatbot"` (in the logs) | The database volume was created with a different `POSTGRES_PASSWORD`. PostgreSQL keeps the **first** password. Put the original back in `.env`, or wipe the database with `docker compose down -v` (deletes all data) and run `docker compose up -d` again |
| `DATABASE_URL is not valid` | Only if you set `DATABASE_URL` yourself: URL-encode special characters in the password, or use `PGHOST` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` |
| App container "unhealthy" | `docker compose logs mychatbot`. `/ready` shows which check fails (database or redis) |
| Logins stop working after scaling | `SESSION_SECRET` must be set (the same for every instance) |
| Webchat replies only arrive after reload | A proxy is buffering. Use the Caddy add-on or `proxy_buffering off` |
| `429 Too many requests` | A rate limit was hit; raise `RATE_LIMIT_*` if it's legitimate traffic |
| Caddy can't get a certificate | DNS must point to the server, and ports 80/443 must be open (`sudo ufw allow 80,443/tcp`) |
| Port 3000 already in use | Set `HOST_PORT=8080` in `.env` |

## 12. Production checklist

- [ ] Strong `ADMIN_PASSWORD`, `ADMIN_TOKEN`, `SESSION_SECRET` and `POSTGRES_PASSWORD`; `chmod 600 .env`
- [ ] HTTPS enabled; `PUBLIC_URL` matches the domain
- [ ] Firewall allows only 22, 80 and 443; PostgreSQL and Redis are not published to the internet (the compose files don't publish them)
- [ ] Daily `pg_dump` backups copied off the server
- [ ] LLM API keys set in `.env`, not typed into agent settings
- [ ] Monitoring on `https://<domain>/ready`
- [ ] Conversation retention chosen (`CONVERSATION_RETENTION_DAYS`) to match your privacy policy
