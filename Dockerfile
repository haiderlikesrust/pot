# syntax=docker/dockerfile:1
# One Node server: the site, the chat (WebSocket) and the payouts. Dokploy runs it as a Swarm service
# and updates it start-first, so the new version takes over before the old one stops (docs/DOKPLOY.md).
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim AS app
WORKDIR /app
# DATA_DIR is where the pots live: mount a Dokploy volume there, or every update starts from zero.
# TRUST_PROXY: Traefik sits in front, so the visitor's address comes from X-Forwarded-For.
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data TRUST_PROXY=1
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node public ./public
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
# Healthy includes "standby": during an update the new server waits for the old one to hand over the data.
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node runs as PID 1 so it receives SIGTERM and can save and hand over before it exits.
CMD ["node", "server.js"]
