FROM ghcr.io/astral-sh/uv:0.9.26@sha256:9a23023be68b2ed09750ae636228e903a54a05ea56ed03a934d00fe9fbeded4b AS uv
FROM ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb AS build
COPY --from=uv /uv /usr/local/bin/uv
COPY jiuwen-runtime.lock /tmp/jiuwen-runtime.lock
ENV UV_PYTHON_INSTALL_DIR=/opt/insight-jiuwen-runtime/python \
    UV_LINK_MODE=copy \
    UV_HTTP_TIMEOUT=90
RUN uv python install 3.11.14 \
    && uv venv --python 3.11.14 --managed-python /opt/insight-jiuwen-runtime/venv \
    && uv pip sync --python /opt/insight-jiuwen-runtime/venv/bin/python \
        --require-hashes /tmp/jiuwen-runtime.lock
ARG WORKSWARM_VERSION
RUN --network=none /opt/insight-jiuwen-runtime/venv/bin/python -c \
    "from importlib.metadata import version; import faiss, jiuwenswarm, numpy; assert version('workswarm') == '${WORKSWARM_VERSION}'"
# The headless runner uses the task's terminfo. The bundled aliases collide on macOS.
RUN rm -rf /opt/insight-jiuwen-runtime/python/*/share/terminfo

FROM scratch
COPY --from=build /opt/insight-jiuwen-runtime /runtime
