# Runs the Telegram bot. Works on any container host; configure it with
# environment variables (see adapters/telegram/src/main.ts).
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
RUN npm install -g pnpm@10.34.10

# Manifests first, so dependencies are only reinstalled when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/providers/package.json packages/providers/
COPY packages/storage/package.json packages/storage/
COPY adapters/telegram/package.json adapters/telegram/
RUN pnpm install --frozen-lockfile --prod --filter "@harmora/telegram..."

COPY packages packages
COPY adapters adapters

USER node
EXPOSE 3000
# Node runs the TypeScript directly, so there is no build step.
CMD ["node", "adapters/telegram/src/main.ts"]
