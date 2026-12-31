#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
deployment=${1:-$PWD}
mkdir -p -- "$deployment"
deployment=$(cd -- "$deployment" && pwd)
env_file=${AGENT_INSIGHT_ENV_FILE:-$deployment/.env}
case "$env_file" in /*) ;; *) env_file="$deployment/$env_file";; esac
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  printf 'Install Node.js 22.13 or later and npm for source deployment.\n' >&2
  exit 1
fi
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exitCode = major > 22 || major === 22 && minor >= 13 ? 0 : 1'; then
  printf 'Source deployment requires Node.js 22.13 or later.\n' >&2
  exit 1
fi
bash "$repo/scripts/prepare-deployment-env.sh" "$env_file" source
read_env() {
  node --env-file="$env_file" -e 'process.stdout.write(process.env[process.argv[1]] || "")' "$1"
}
path_at_deployment() {
  case "$1" in /*) printf '%s' "$1";; *) printf '%s/%s' "$deployment" "$1";; esac
}

benchmark_datasets=$(read_env EVALUATION_HARBOR_IMPORTS)
default_benchmark_datasets="$deployment/config/benchmark-datasets.yaml"
if [[ -z "$benchmark_datasets" && ( -e "$default_benchmark_datasets" || -L "$default_benchmark_datasets" ) ]]; then
  benchmark_datasets="$default_benchmark_datasets"
fi
if [[ -n "$benchmark_datasets" ]]; then
  export EVALUATION_HARBOR_IMPORTS="$(path_at_deployment "$benchmark_datasets")"
fi

data_setting=$(read_env PLATFORM_DATA_DIRECTORY)
log_setting=$(read_env PLATFORM_LOG_DIRECTORY)
data=$(path_at_deployment "${data_setting:-data}")
harbor_store=$(read_env EVALUATION_HARBOR_STORE)
EVALUATION_HARBOR_STORE=$(path_at_deployment "${harbor_store:-$data/harbor}")
export EVALUATION_HARBOR_STORE
logs=$(path_at_deployment "${log_setting:-logs}")
sqlite=$(read_env SQLITE_PATH)
artifacts=$(read_env PLATFORM_ARTIFACT_DIRECTORY)
web_port=$(read_env WEB_PORT)
api_port=$(read_env API_PORT)
public_origin=$(read_env PLATFORM_PUBLIC_URL)
clickhouse=$(read_env CLICKHOUSE_URL)
install_artifacts=$(read_env PLATFORM_INSTALL_ARTIFACT_DIRECTORY)
web_port=${web_port:-4311}
api_port=${api_port:-4310}
artifacts=$(path_at_deployment "${artifacts:-$data/artifacts}")
web_host=$(read_env WEB_HOST)
web_host=${web_host:-0.0.0.0}
mkdir -p -- "$data" "$logs" "$EVALUATION_HARBOR_STORE"
if [[ "$(read_env STORAGE_ARTIFACT_ADAPTER)" != s3 ]]; then mkdir -p -- "$artifacts"; fi

printf 'Checking server Harbor for grading and Benchmark imports...\n'
harbor_python=$(read_env EVALUATION_HARBOR_PYTHON)
harbor_cli=$(read_env EVALUATION_HARBOR_CLI)
case "$harbor_python" in */*) harbor_python=$(path_at_deployment "$harbor_python");; esac
case "$harbor_cli" in */*) harbor_cli=$(path_at_deployment "$harbor_cli");; esac
if ! python3 -c 'import tomllib' >/dev/null 2>&1; then
  printf 'Source deployment requires Python 3.11 or later to prepare server Harbor.\n' >&2
  exit 1
fi
harbor_runtime=$(python3 -B "$repo/extensions/evaluation/benchmarks/harbor/platform_runtime.py" \
  "$data" "$harbor_python" "$harbor_cli")
IFS=$'\t' read -r EVALUATION_HARBOR_PYTHON EVALUATION_HARBOR_CLI <<< "$harbor_runtime"
export EVALUATION_HARBOR_PYTHON EVALUATION_HARBOR_CLI
printf 'Server Harbor ready. Python: %s, CLI: %s\n' "$EVALUATION_HARBOR_PYTHON" "$EVALUATION_HARBOR_CLI"

export SQLITE_PATH=$(path_at_deployment "${sqlite:-$data/platform.sqlite3}")
export CLICKHOUSE_URL=${clickhouse:-http://127.0.0.1:8123}
export PLATFORM_ARTIFACT_DIRECTORY="$artifacts"
export PLATFORM_LOG_DIRECTORY="$logs"
export API_PORT="$api_port"
api_host=$(read_env API_HOST)
export API_HOST=${api_host:-127.0.0.1}
case "$api_host" in
  ''|0.0.0.0) api_host=127.0.0.1 ;;
  ::) api_host='[::1]' ;;
  *:*) api_host="[$api_host]" ;;
esac
export AGENT_INSIGHT_API_URL="http://$api_host:$api_port"
export AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN=$(read_env AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN)
export WEB_PORT="$web_port"
export PLATFORM_PUBLIC_URL="$public_origin"

api_pid=''
web_pid=''
temporary_release=''
stop() {
  for pid in "$web_pid" "$api_pid"; do
    [[ -z "$pid" ]] || kill "$pid" 2>/dev/null || true
  done
  wait || true
  if [[ -n "$temporary_release" ]]; then
    rm -rf -- "$temporary_release"
  fi
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -n "$install_artifacts" ]]; then
  export PLATFORM_INSTALL_ARTIFACT_DIRECTORY=$(path_at_deployment "$install_artifacts")
elif [[ -e "$repo/.git" ]] &&
     revision=$(git -C "$repo" rev-parse --verify HEAD 2>/dev/null) &&
     source_changes=$(git -C "$repo" status --porcelain -- deploy/collectors apps/client extensions packages package.json package-lock.json) &&
     [[ -z "$source_changes" ]]; then
  export PLATFORM_INSTALL_ARTIFACT_DIRECTORY="$data/client-installers/$revision"
else
  temporary_release=$(mktemp -d "$data/.client-installers-XXXXXXXX")
  export PLATFORM_INSTALL_ARTIFACT_DIRECTORY="$temporary_release/release"
fi

cd -- "$repo"
npm ci --replace-registry-host=always --no-audit --no-fund
node_modules/.bin/opencode --version
npm --prefix apps/web ci --replace-registry-host=always --no-audit --no-fund
if [[ ! -f "$PLATFORM_INSTALL_ARTIFACT_DIRECTORY/manifest.json" ]]; then
  if ! python3 -c 'import tomllib, pip' >/dev/null 2>&1; then
    printf 'Install Python 3.11 or later with pip to build client installers, or point PLATFORM_INSTALL_ARTIFACT_DIRECTORY to a release.\n' >&2
    exit 1
  fi
  if ! node --env-file="$env_file" deploy/collectors/build-client-install.mjs "$PLATFORM_INSTALL_ARTIFACT_DIRECTORY" &&
     [[ ! -f "$PLATFORM_INSTALL_ARTIFACT_DIRECTORY/manifest.json" ]]; then
    exit 1
  fi
fi
(
  cd apps/web
  node node_modules/next/dist/bin/next build
)
if ! node --env-file="$env_file" --import tsx apps/server/src/bootstrap/migrate-observation.ts; then
  printf 'Database initialization failed. Check that the configured ClickHouse and transaction database are available, then inspect %s.\n' "$logs" >&2
  exit 1
fi

node --env-file="$env_file" --import tsx apps/server/src/bootstrap/http.ts >>"$logs/server.log" 2>&1 &
api_pid=$!
node - "$AGENT_INSIGHT_API_URL/ready" "$api_pid" <<'JS'
const [url, pid] = process.argv.slice(2);
const delay = require('node:timers/promises').setTimeout;
(async () => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { process.kill(Number(pid), 0); } catch { break; }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await delay(500);
  }
  throw new Error('API did not become ready. Check server.log.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
JS
(
  cd apps/web
  exec node node_modules/next/dist/bin/next start --hostname "$web_host" --port "$web_port"
) >>"$logs/web.log" 2>&1 &
web_pid=$!
if [[ -n "$public_origin" ]]; then
  printf 'Platform URL %s. Logs are in %s.\n' "$public_origin" "$logs"
else
  printf 'Web listening on %s port %s. Open http://<server-IP>:%s. Logs are in %s.\n' "$web_host" "$web_port" "$web_port" "$logs"
fi
wait "$web_pid"
