# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --replace-registry-host=always --no-audit --no-fund

FROM api-deps AS release
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/collector-build
ENV PATH=/opt/collector-build/bin:$PATH
COPY LICENSE* ./
COPY deploy/collectors ./deploy/collectors
COPY extensions ./extensions
COPY apps/client ./apps/client
COPY packages ./packages
RUN node deploy/collectors/build-client-install.mjs /client-installers

FROM api-deps AS api
WORKDIR /app
COPY LICENSE ./LICENSE
COPY apps/server ./apps/server
COPY apps/client ./apps/client
COPY packages ./packages
COPY extensions ./extensions
COPY --from=release /client-installers /app/client-installers
ENV PLATFORM_INSTALL_ARTIFACT_DIRECTORY=/app/client-installers
ENV OBS_ARTIFACT_DIRECTORY=/data/artifacts
ENV SQLITE_PATH=/data/platform.sqlite3
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4310
CMD ["node", "--import", "tsx", "apps/server/src/bootstrap/http.ts"]

FROM ${NODE_IMAGE} AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/
RUN npm --prefix apps/web ci --replace-registry-host=always --no-audit --no-fund
COPY apps/web ./apps/web
COPY packages ./packages
ENV AGENT_INSIGHT_API_URL=http://127.0.0.1:4310
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm --prefix apps/web run build

FROM ${NODE_IMAGE} AS web
WORKDIR /app/apps/web
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV AGENT_INSIGHT_API_URL=http://127.0.0.1:4310
COPY --from=web-build --chown=node:node /app/apps/web/package.json /app/apps/web/next.config.ts ./
COPY --from=web-build --chown=node:node /app/apps/web/public ./public
COPY --from=web-build --chown=node:node /app/apps/web/node_modules ./node_modules
COPY --from=web-build --chown=node:node /app/apps/web/.next ./.next
USER node
EXPOSE 4311
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "4311"]
