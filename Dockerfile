FROM oven/bun:1.3.14 AS deps
WORKDIR /app

COPY package.json bun.lock ./
ENV BUN_FEATURE_FLAG_DISABLE_STREAMING_INSTALL=1
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile

FROM deps AS builder
COPY prisma/schema.prisma ./prisma/
RUN bun run prisma:generate

COPY next.config.ts postcss.config.mjs source.config.ts tsconfig.json ./
COPY content ./content
COPY public ./public
COPY tests ./tests
COPY src ./src
RUN --mount=type=cache,target=/app/.next/cache bun run build

FROM oven/bun:1.3.14-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

FROM runtime AS migration
# Install only the locked Prisma CLI and fetch its native engines at build time.
COPY bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    --mount=type=cache,target=/root/.cache/prisma \
    bun add "$(bun -p 'Bun.JSONC.parse(await Bun.file("bun.lock").text()).packages.prisma[0]')" \
    && bun run prisma --version
COPY prisma/schema.prisma ./prisma/
COPY prisma/migrations ./prisma/migrations
CMD ["bun", "run", "prisma", "migrate", "deploy"]

FROM runtime AS runner
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

EXPOSE 3000
CMD ["bun", "server.js"]
