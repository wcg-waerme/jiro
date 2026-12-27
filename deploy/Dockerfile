FROM oven/bun:1.4.5 AS bun
FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY src src
COPY static static
COPY tests tests
COPY tsconfig.json vite.config.ts ./
RUN bun run check && bun test && bun run build && node tests/oauth.mjs && node tests/oauth.mjs --content && node --test tests/jira-cache.mjs tests/privacy.mjs tests/privacy-worker.mjs && node tests/privacy-startup.mjs && node tests/privacy-recovery.mjs

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/build ./build
COPY --from=build /app/package.json ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
USER node
# Verify server imports without the build stage's node_modules.
RUN node --input-type=module -e "import './build/handler.js'"
CMD ["node","build/index.js"]
