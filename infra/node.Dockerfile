# One image recipe for the TypeScript services: api, agents, worker.
#   docker build -f infra/node.Dockerfile --build-arg APP=api -t jobpilot-api .
FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
ARG APP
ENV APP=${APP} NODE_ENV=production
WORKDIR /app/apps/${APP}
CMD ["pnpm", "start"]
