# Build stage
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Runtime stage
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    REM_HOST=0.0.0.0 \
    REM_PORT=4321 \
    REM_CACHE_DIR=/data/cache \
    REM_CONFIG_DIR=/data/config

RUN mkdir -p /data/cache /data/config && chown -R node:node /data

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY harness ./harness
COPY web ./web
COPY examples ./examples

USER node

EXPOSE 4321
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.REM_PORT||process.env.PORT||4321)+'/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/cli.js", "web", "--no-open"]
