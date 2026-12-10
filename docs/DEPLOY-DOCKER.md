# Deploying MyChatBot with Docker

This guide runs the platform as a Docker container on any machine: your laptop, a VPS (DigitalOcean, Vultr, AWS Lightsail, Azure VM, Viettel/FPT Cloud, …) or an on-premise server. Then it puts the platform on a public HTTPS domain.

| File | Purpose |
|---|---|
| `Dockerfile` | Production image: Node 22 Alpine, runs as a non-root user, health check, data in `/data` |
| `docker-compose.yml` | The app plus a persistent volume |
| `docker-compose.https.yml` | Optional add-on: Caddy reverse proxy with automatic Let's Encrypt HTTPS |
| `deploy/Caddyfile` | Caddy config (streams webchat/inbox events without buffering) |

---

## 1. Prerequisites

- Docker Engine 24+ with the Compose plugin (`docker compose version`)
- About 512 MB RAM, 1 vCPU and 1 GB disk is enough for testing
- For HTTPS: a domain name and ports **80** and **443** open on the server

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

Edit `.env`. At minimum, set:

```ini
ADMIN_TOKEN=a-long-random-password      # admin API key; compose refuses to start without it
ADMIN_PASSWORD=another-strong-password  # first admin login (admin@mychatbot.local)
PUBLIC_URL=http://localhost:3000        # your public URL, e.g. https://chat.example.com
DEFAULT_LLM_PROVIDER=mock               # or openai / anthropic / azureOpenAI / openaiCompatible
OPENAI_API_KEY=                         # if using OpenAI
ANTHROPIC_API_KEY=                      # if using Anthropic
```

Generate a strong token with `openssl rand -hex 24`.

> Keep `.env` out of git. It is already in `.gitignore` and `.dockerignore`.

## 3. Run it (HTTP)

```bash
docker compose up -d --build
docker compose ps              # STATUS should become "healthy" after about 10 s
docker compose logs -f         # Ctrl+C to stop following
```

Open:

- Console: `http://<server-ip>:3000`. Sign in as `ADMIN_EMAIL` (default `admin@mychatbot.local`) with `ADMIN_PASSWORD`, which falls back to `ADMIN_TOKEN`.
- Webchat demo: `http://<server-ip>:3000/webchat/demo.html`
- Health: `http://<server-ip>:3000/health`

To use a different host port, add `HOST_PORT=8080` to `.env`.

## 4. Put it on HTTPS with your domain (recommended)

You need HTTPS to embed the webchat on a real website and to receive Telegram or WhatsApp webhooks.

1. Point your domain's DNS **A record** (for example `chat.example.com`) to the server IP.
2. Add the domain to `.env` and set the public URL to match:

   ```ini
   DOMAIN=chat.example.com
   PUBLIC_URL=https://chat.example.com
   ```

3. Start the app with the HTTPS add-on:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
   ```

Caddy gets and renews the Let's Encrypt certificate automatically. With the add-on, port 3000 is no longer published, so all traffic goes through HTTPS on 443.

Then embed the widget on any site:

```html
<script src="https://chat.example.com/webchat/widget.js" data-endpoint="ep_xxx" async></script>
```

### Already using Nginx?

Skip the add-on and proxy to port 3000. Turn off buffering so realtime events stream:

```nginx
server {
  server_name chat.example.com;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;          # required for webchat / live inbox (Server-Sent Events)
    proxy_read_timeout 1h;
  }
  # listen 443 ssl; … (e.g. certbot --nginx)
}
```

## 5. Run without Compose (plain Docker)

```bash
docker build -t mychatbot .
docker volume create mychatbot-data
docker run -d --name mychatbot --restart unless-stopped \
  -p 3000:3000 --env-file .env \
  -v mychatbot-data:/data \
  mychatbot
```

## 6. Data, backups and restore

All agents, flows, knowledge, endpoints and conversations are stored in `/data/db.json` inside the `mychatbot-data` volume. That volume survives container restarts, rebuilds and upgrades.

```bash
# Back up
docker compose cp mychatbot:/data/db.json ./backup-$(date +%F).json

# Restore (stop first so the running app doesn't overwrite the file)
docker compose stop mychatbot
docker compose cp ./backup-2026-12-10.json mychatbot:/data/db.json
docker compose start mychatbot
```

To back up only the project configuration (without conversations), use **Console → Snapshots → Export**.

> `docker compose down -v` **deletes the volume and all data**. Use `docker compose down` without `-v`.

## 7. Updating

```bash
git pull
docker compose up -d --build          # add "-f docker-compose.https.yml" if you use HTTPS
docker image prune -f                  # optional: remove old images
```

Before a big update, take a snapshot in the console.

## 8. Optional: publish the image to GitHub Container Registry

This lets servers pull a ready-made image instead of building it:

```bash
echo <GITHUB_TOKEN_WITH_write:packages> | docker login ghcr.io -u cmtri92 --password-stdin
docker build -t ghcr.io/cmtri92/aichatbotplatform:latest .
docker push ghcr.io/cmtri92/aichatbotplatform:latest
```

On the server, replace `build: .` in `docker-compose.yml` with `image: ghcr.io/cmtri92/aichatbotplatform:latest`, then run `docker compose pull && docker compose up -d`.

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| `required variable ADMIN_TOKEN is missing a value` | Set `ADMIN_TOKEN` in `.env` |
| Container keeps restarting | `docker compose logs mychatbot`. Usually a bad `.env` value |
| `EACCES` writing `/data/db.json` | The volume was created by an older image. Run `docker compose run --rm -u root mychatbot chown -R node:node /data` |
| Webchat replies only arrive after reload | A proxy is buffering. Use the Caddy add-on or `proxy_buffering off` in Nginx |
| Caddy can't get a certificate | Check that DNS points to the server and that ports 80 and 443 are open (`sudo ufw allow 80,443/tcp`) |
| Demo booking or order lookup says "system isn't responding" | The demo HTTP nodes call `{{system.baseUrl}}`, which is `PUBLIC_URL`. Check that the server can reach its own public URL, or point those nodes at your real backend APIs |
| Agent answers "No API key for openai" | Add the key to `.env`, then run `docker compose up -d` (recreates the container with the new env) |
| Port 3000 already in use | Set `HOST_PORT=8080` in `.env` |

## 10. Production checklist

- [ ] Strong `ADMIN_TOKEN`, and `.env` file permissions set to `chmod 600 .env`
- [ ] HTTPS enabled, and `PUBLIC_URL` matches the domain
- [ ] Firewall allows only 22, 80 and 443
- [ ] Regular backups of `/data/db.json` (for example a daily cron job using the backup command above)
- [ ] LLM API keys set as environment variables, not typed into agent settings
- [ ] Monitoring on `/health`
