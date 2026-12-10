FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first (better layer caching)
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node . .

# Data directory must be owned by the non-root user, or the app cannot save
RUN mkdir -p /data && chown node:node /data
ENV PORT=3000 DATA_FILE=/data/db.json
VOLUME ["/data"]
EXPOSE 3000

USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "src/server.js"]
