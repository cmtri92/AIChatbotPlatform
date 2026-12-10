FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=3000 DATA_FILE=/data/db.json
VOLUME ["/data"]
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
