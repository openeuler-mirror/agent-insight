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
deployment_settings=$("${compose[@]}" config --environment | awk '
  /^AGENT_INSIGHT_API_IMAGE=.+/ { api=substr($0,index($0,"=")+1) }
  /^EVALUATION_HARBOR_VERIFIER_IMAGE=.+/ { verifier=substr($0,index($0,"=")+1) }
  /^CLICKHOUSE_URL=.+/ { external=1 }
  /^CLICKHOUSE_USER=.+/ { user=1 }
  /^CLICKHOUSE_PASSWORD=.+/ { password=1 }
  /^EVALUATION_HARBOR_IMPORTS=.+/ { explicit_datasets=1 }
  /^EVALUATION_SKILL_RUNNER_DOCKER_SOCKET=.+/ { skill_runner=1 }
  /^EVALUATION_HARBOR_STORE=.+/ { store=1 }
  /^EVALUATION_BENCHMARK_SIGNING_KEY=.+/ { signing_key=1 }
  END {
    print (external ? "external" : user && password ? "bundled" : "missing-credentials"),
      (explicit_datasets ? "explicit" : store && signing_key ? "default" : "disabled"), skill_runner + 0,
      (api ? api : "agent-insight-api:local"), verifier
  }
')
read -r clickhouse_mode benchmark_datasets_mode skill_runner api_image verifier_image <<< "$deployment_settings"
default_benchmark_datasets="$deployment/config/benchmark-datasets.yaml"
if [[ "$benchmark_datasets_mode" == default && ( -e "$default_benchmark_datasets" || -L "$default_benchmark_datasets" ) ]]; then
  compose+=(-f "$repo/deploy/compose/benchmark-datasets.yaml")
fi
if [[ "$skill_runner" == 1 ]]; then
  compose+=(-f "$repo/deploy/compose/evaluator-skill-runner.yaml")
fi
case "$clickhouse_mode" in
  external) ;;
  bundled) compose+=(--profile bundled-clickhouse) ;;
  *)
    printf 'Set CLICKHOUSE_USER and CLICKHOUSE_PASSWORD for bundled ClickHouse in %s, or set CLICKHOUSE_URL to use an existing service.\n' "$env_file" >&2
    exit 1 ;;
esac
# The API permission probe runs before Compose would normally pull a missing image.
docker image inspect "$api_image" >/dev/null 2>&1 || "${compose[@]}" pull api
source "$repo/scripts/prepare-verifier-docker.sh"
prepare_verifier_docker "$api_image" "$verifier_image"
export INSIGHT_DEPLOY_DOCKER_SOCKET="$verifier_socket" INSIGHT_DEPLOY_DOCKER_GID="$verifier_gid"
compose+=(-f "$repo/deploy/compose/harbor-verifier.yaml")
"${compose[@]}" up -d --wait
"${compose[@]}" ps
