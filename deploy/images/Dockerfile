# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=agent-insight-npm,target=/root/.npm \
    npm ci --replace-registry-host=always --no-audit --no-fund

FROM ${NODE_IMAGE} AS collector-tools
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/collector-build
ENV PATH=/opt/collector-build/bin:$PATH

FROM ghcr.io/astral-sh/uv:0.9.26 AS harbor-uv

FROM ${NODE_IMAGE} AS harbor-platform
COPY --from=harbor-uv /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/harbor-python
RUN uv venv --python 3.12 /opt/harbor \
    && uv pip install --python /opt/harbor/bin/python --no-cache 'harbor==0.27.0'

FROM collector-tools AS release
WORKDIR /app
COPY --from=api-deps /app/node_modules ./node_modules
COPY package.json ./
COPY LICENSE* ./
COPY deploy/collectors ./deploy/collectors
COPY extensions ./extensions
COPY apps/client ./apps/client
COPY packages ./packages
RUN --mount=type=cache,id=agent-insight-pip,target=/root/.cache/pip \
    node deploy/collectors/build-client-install.mjs /client-installers

FROM api-deps AS api
WORKDIR /app
COPY LICENSE ./LICENSE
COPY apps/server ./apps/server
COPY apps/client ./apps/client
COPY packages ./packages
COPY extensions ./extensions
COPY example/coding-demo ./example/coding-demo
COPY --from=release /client-installers /app/client-installers
COPY --from=harbor-platform /opt/harbor-python /opt/harbor-python
COPY --from=harbor-platform /opt/harbor /opt/harbor
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && /opt/harbor/bin/python -c 'import tomllib' && LITELLM_LOCAL_MODEL_COST_MAP=True /opt/harbor/bin/harbor --version
ENV EVALUATION_HARBOR_PYTHON=/opt/harbor/bin/python
ENV EVALUATION_HARBOR_CLI=/opt/harbor/bin/harbor
ENV EVALUATION_SKILL_RUNNER_REQUIRED=1
ENV PLATFORM_INSTALL_ARTIFACT_DIRECTORY=/app/client-installers
ENV OBS_ARTIFACT_DIRECTORY=/data/artifacts
ENV SQLITE_PATH=/data/platform.sqlite3
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4310
CMD ["node", "--import", "tsx", "apps/server/src/bootstrap/http.ts"]

FROM docker:29-cli AS skill-docker-cli

FROM api-deps AS skill-runner
COPY --from=skill-docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY apps/server ./apps/server
COPY packages ./packages
ENV DOCKER_HOST=unix:///run/insight-skill/docker.sock
EXPOSE 8095
CMD ["node", "--import", "tsx", "apps/server/src/bootstrap/evaluator-skill-runner.ts"]

FROM ${NODE_IMAGE} AS web-build
WORKDIR /app
ARG TARGETARCH
COPY package.json ./
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/
RUN --mount=type=cache,id=agent-insight-npm,target=/root/.npm \
    npm --prefix apps/web ci --replace-registry-host=always --no-audit --no-fund
COPY apps/web ./apps/web
COPY packages ./packages
ENV AGENT_INSIGHT_WEB_STANDALONE=1
ENV AGENT_INSIGHT_API_URL=http://127.0.0.1:4310
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,id=agent-insight-next-${TARGETARCH},target=/app/apps/web/.next/cache,sharing=locked \
    npm --prefix apps/web run build

FROM ${NODE_IMAGE} AS web
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=4311
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone/ ./
COPY --from=web-build --chown=node:node /app/apps/web/public ./apps/web/public
COPY --from=web-build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 4311
CMD ["node", "apps/web/server.js"]
