#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
deployment=${1:-$PWD}
mkdir -p -- "$deployment"
deployment=$(cd -- "$deployment" && pwd)
env_file=${AGENT_INSIGHT_ENV_FILE:-$deployment/.env}
case "$env_file" in /*) ;; *) env_file="$deployment/$env_file";; esac

if ! docker compose version >/dev/null 2>&1; then
  printf 'Install Docker Engine and Docker Compose v2 before using image deployment.\n' >&2
  exit 1
fi
bash "$repo/scripts/prepare-deployment-env.sh" "$env_file" image
export AGENT_INSIGHT_ENV_FILE="$env_file"
compose=(docker compose --project-directory "$deployment" --env-file "$env_file" -f "$repo/deploy/compose/platform.yaml")
clickhouse_mode=$("${compose[@]}" config --environment | awk '
  /^(CLICKHOUSE_URL|OBS_CLICKHOUSE_URL)=.+/ { external=1 }
  /^CLICKHOUSE_USER=.+/ { user=1 }
  /^CLICKHOUSE_PASSWORD=.+/ { password=1 }
  END { print external ? "external" : user && password ? "bundled" : "missing-credentials" }
')
case "$clickhouse_mode" in
  external) ;;
  bundled) compose+=(--profile bundled-clickhouse) ;;
  *)
    printf 'Set CLICKHOUSE_USER and CLICKHOUSE_PASSWORD for bundled ClickHouse in %s, or set CLICKHOUSE_URL to use an existing service.\n' "$env_file" >&2
    exit 1 ;;
esac
"${compose[@]}" up -d --wait
"${compose[@]}" ps
