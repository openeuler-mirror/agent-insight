#!/bin/sh
# Build the compatible runtime in a disposable, target-architecture Linux container.
# stdout is exclusively the tar stream consumed by the device.
set -eu
exec 3>&1 1>&2
version=$1
python_version=$2
export UV_PYTHON_INSTALL_DIR=/opt/insight-jiuwen-runtime/python UV_LINK_MODE=copy UV_HTTP_TIMEOUT=90
runtime=/opt/insight-jiuwen-runtime
uv=/build/uv
"$uv" python install "$python_version"
"$uv" venv --python "$python_version" --managed-python "$runtime/venv"
lock=/build/jiuwen-runtime.lock
if [ "$version" != "$3" ]; then
    printf 'workswarm==%s\n' "$version" > /tmp/requirements.in
    lock=/tmp/jiuwen-runtime.lock
    "$uv" pip compile --python "$runtime/venv/bin/python" --generate-hashes -o "$lock" /tmp/requirements.in >/dev/null
fi
"$uv" pip sync --python "$runtime/venv/bin/python" --require-hashes "$lock"
"$runtime/venv/bin/python" -c 'import sys, numpy; from importlib.metadata import version; assert version("workswarm") == sys.argv[1]' "$version"
"$runtime/venv/bin/jiuwenswarm-process" --help >/dev/null
# The task supplies terminfo. Bundled aliases collide on case-insensitive filesystems.
rm -rf "$runtime"/python/*/share/terminfo
mv "$runtime" /tmp/runtime
tar -C /tmp -cf - runtime >&3
