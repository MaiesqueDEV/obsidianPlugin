# syntax=docker/dockerfile:1

FROM node:25-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS builder
WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/crypto/package.json ./packages/crypto/
COPY packages/sync-protocol/package.json ./packages/sync-protocol/
COPY apps/server/package.json ./apps/server/

RUN pnpm install --frozen-lockfile --filter @vaultbridge/server...

COPY packages ./packages
COPY apps/server ./apps/server

RUN pnpm --filter @vaultbridge/server... build
RUN pnpm --filter @vaultbridge/server --prod deploy /app/deploy

FROM node:25-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV STORAGE_LOCAL_PATH=/data/blobs

RUN mkdir -p /data/blobs && chown -R node:node /app /data/blobs

COPY --from=builder --chown=node:node /app/deploy/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/deploy/package.json ./package.json
COPY --from=builder --chown=node:node /app/apps/server/dist ./dist
COPY --from=builder --chown=node:node /app/apps/server/migrations ./migrations

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/health || exit 1

CMD ["sh", "-c", "node dist/database/migrate.js && exec node dist/server.js"]
