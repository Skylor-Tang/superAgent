# One process, one SQLite file. Build the panel, keep the runtime dependency, and let /data persist the state directory.
FROM node:22.18-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY bin ./bin
COPY prompts ./prompts
RUN npm run web:build && npm prune --omit=dev

FROM node:22.18-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    SUPERAGENT_STATE_DIR=/data
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY bin ./bin
COPY prompts ./prompts
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "src/app/server.ts"]
