# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim
ARG UBI_RUNTIME=registry.access.redhat.com/ubi9/nodejs-22-minimal@sha256:7c874c530796d2ddad50fb52ca9288a0f08bdfa630fe0e8e6df3f775f94cbdfd

FROM ${NODE_IMAGE} AS node-base

FROM node-base AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=agent-insight-npm,target=/root/.npm \
    npm ci --omit=dev --replace-registry-host=always --no-audit --no-fund
# Use the baseline build even when the build host supports AVX2.
ARG TARGETARCH
RUN if [ "$TARGETARCH" = amd64 ]; then \
      rm -f node_modules/@opencode/cli/bin/opencode.exe && ln node_modules/@opencode/cli-linux-x64-baseline/bin/opencode node_modules/@opencode/cli/bin/opencode.exe; \
    fi \
    && rm -rf node_modules/@opencode/cli-* node_modules/@napi-rs/canvas-linux-*-musl \
    && node_modules/.bin/opencode --version \
    && find node_modules -type f \( -name '*.map' -o -name '*.d.ts' \) -delete

FROM api-deps AS verifier-build
COPY packages ./packages
COPY extensions/evaluation ./extensions/evaluation
RUN node_modules/.bin/esbuild extensions/evaluation/evaluators/harbor-verifier.ts \
    --bundle --platform=node --format=esm --target=node22 --outfile=/app/verifier.mjs \
    --banner:js="import {createRequire as makeRequire} from 'node:module'; const require=makeRequire(import.meta.url);"

FROM node-base AS collector-tools
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/collector-build
ENV PATH=/opt/collector-build/bin:$PATH

FROM ghcr.io/astral-sh/uv:0.9.26 AS harbor-uv

FROM node-base AS harbor-python
COPY --from=harbor-uv /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/harbor-python
RUN uv venv --python 3.12 /opt/harbor

FROM harbor-python AS harbor-platform
RUN --mount=type=cache,id=agent-insight-uv,target=/root/.cache/uv \
    UV_CONCURRENT_DOWNLOADS=4 UV_HTTP_TIMEOUT=120 \
    uv pip install --link-mode=copy --python /opt/harbor/bin/python 'harbor==0.27.0'

FROM docker:29-cli AS skill-docker-cli

FROM swr.cn-north-4.myhuaweicloud.com/agent-insight/agent-insight-e2e@sha256:125fbbffbd9a8267c8206bed530dea3b5bf94e6ec2d4b91a7070715a2a06812f AS pr-ci
COPY --from=skill-docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=harbor-platform /opt/harbor-python /opt/harbor-python
COPY --from=harbor-platform /opt/harbor /opt/harbor
COPY --from=harbor-uv /uv /opt/harbor/bin/uv
RUN --network=none docker --version \
    && /opt/harbor/bin/uv --offline pip check --python /opt/harbor/bin/python \
    && /opt/harbor/bin/python -B -c 'import sys, importlib.metadata as m; assert sys.version_info[:2] == (3, 12) and m.version("harbor") == "0.27.0"'

# The offline packager exports only third-party layers from this target.
FROM ${UBI_RUNTIME} AS offline-runtime
USER 0
ENTRYPOINT []
RUN microdnf install -y --setopt=install_weak_deps=0 --setopt=tsflags=nodocs \
      vim-minimal procps-ng gzip less findutils unzip which \
    && microdnf clean all
WORKDIR /app
RUN mkdir -p /data /tmp/agent-insight \
    && chown 1000:0 /data /tmp/agent-insight \
    && chmod 0770 /data /tmp/agent-insight
ENV HOME=/tmp/agent-insight \
    XDG_CACHE_HOME=/tmp/agent-insight/.cache \
    XDG_CONFIG_HOME=/tmp/agent-insight/.config \
    XDG_DATA_HOME=/tmp/agent-insight/.local/share \
    XDG_STATE_HOME=/tmp/agent-insight/.local/state \
    NPM_CONFIG_CACHE=/tmp/agent-insight/.npm \
    NPM_CONFIG_PREFIX=/tmp/agent-insight/.npm-global
USER 1000:0

FROM offline-runtime AS offline-deps
COPY --from=harbor-platform /opt/harbor-python /opt/harbor-python
COPY --from=harbor-platform /opt/harbor /opt/harbor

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

FROM debian:bookworm-slim AS runtime
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
RUN node --version && groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home node
WORKDIR /app

# Share the interpreter, keeping Harbor packages and Docker CLI in the API only.
FROM runtime AS evaluation-runtime
COPY --from=harbor-python /opt/harbor-python /opt/harbor-python
RUN ln -s /opt/harbor-python/cpython-3.12.*/bin/python3.12 /usr/local/bin/python3 \
    && python3 -I -B -c 'import ctypes, sys; assert sys.version_info[:2] == (3, 12); ctypes.CDLL("libseccomp.so.2")'

FROM evaluation-runtime AS harbor-verifier
COPY --chmod=0555 --from=api-deps /app/node_modules/@opencode/cli/bin/opencode.exe /usr/local/bin/opencode
USER 1000:1000
ENTRYPOINT ["node"]

FROM evaluation-runtime AS api
COPY --from=skill-docker-cli /usr/local/bin/docker /usr/local/bin/docker
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data && chown node:node /data
COPY --from=harbor-platform /opt/harbor /opt/harbor
RUN /opt/harbor/bin/python -B -c 'import tomllib' \
    && PYTHONDONTWRITEBYTECODE=1 LITELLM_LOCAL_MODEL_COST_MAP=True /opt/harbor/bin/harbor --version
COPY --from=api-deps /app/node_modules ./node_modules
COPY package.json ./
COPY LICENSE ./LICENSE
COPY apps/server/src ./apps/server/src
COPY packages ./packages
COPY extensions/diagnosis ./extensions/diagnosis
COPY extensions/evaluation ./extensions/evaluation
COPY extensions/optimization ./extensions/optimization
COPY extensions/observation/agent-runtimes/opencode ./extensions/observation/agent-runtimes/opencode
COPY example/coding-demo ./example/coding-demo
COPY --from=release /client-installers /app/client-installers
COPY --chmod=0444 --from=verifier-build /app/verifier.mjs ./
ENV EVALUATION_HARBOR_PYTHON=/opt/harbor/bin/python
ENV EVALUATION_HARBOR_CLI=/opt/harbor/bin/harbor
ENV EVALUATION_SKILL_RUNNER_REQUIRED=1
ENV PLATFORM_INSTALL_ARTIFACT_DIRECTORY=/app/client-installers
ENV PLATFORM_ARTIFACT_DIRECTORY=/data/artifacts
ENV SQLITE_PATH=/data/platform.sqlite3
USER node
RUN node_modules/.bin/opencode --version
EXPOSE 4310
CMD ["node", "--import", "tsx", "apps/server/src/bootstrap/http.ts"]


FROM api-deps AS skill-runner
COPY --from=skill-docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY apps/server ./apps/server
COPY packages ./packages
ENV DOCKER_HOST=unix:///run/insight-skill/docker.sock
EXPOSE 8095
CMD ["node", "--import", "tsx", "apps/server/src/bootstrap/evaluator-skill-runner.ts"]

FROM node-base AS web-build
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
RUN cd apps/web/.next/standalone/apps/web \
    && rm -rf node_modules/@img/sharp*linuxmusl-* node_modules/@img/sharp-wasm32 \
    && find . -type f -name '*.map' -delete

FROM runtime AS web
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
