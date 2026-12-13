FROM node:24.21.0-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
COPY tsconfig.json ./
RUN pnpm build && pnpm prune --prod

FROM node:24.21.0-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/.safar-data && chown node:node /app/.safar-data
USER node
ENV HOST=0.0.0.0 PORT=4310 NODE_OPTIONS=--max-old-space-size=320
EXPOSE 4310
CMD ["node", "--import", "tsx", "apps/api/main.ts"]
