#!/usr/bin/env bash
set -euo pipefail
umask 077

target=${1:?Pass the platform environment file path}
mode=${2:?Pass source or image}
template=${3:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/.env.example}

case "$mode" in
  source|image) ;;
  *) printf 'Choose source or image deployment.\n' >&2; exit 1 ;;
esac

if [[ -f "$target" ]]; then
  exit 0
fi
mkdir -p -- "$(dirname -- "$target")"
temporary=$(mktemp "$target.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT

random_secret() {
  od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]'
}

token=$(random_secret)
password=$(random_secret)
clickhouse_user=''
clickhouse_password=''
if [[ "$mode" == image ]]; then
  clickhouse_user=agent_insight
  clickhouse_password=$(random_secret)
fi

while IFS= read -r line || [[ -n "$line" ]]; do
  case "$line" in
    OBS_TOKEN=) printf 'OBS_TOKEN=%s\n' "$token" ;;
    PLATFORM_LOCAL_ACCOUNT_PASSWORD=) printf 'PLATFORM_LOCAL_ACCOUNT_PASSWORD=%s\n' "$password" ;;
    CLICKHOUSE_USER=) printf 'CLICKHOUSE_USER=%s\n' "$clickhouse_user" ;;
    CLICKHOUSE_PASSWORD=) printf 'CLICKHOUSE_PASSWORD=%s\n' "$clickhouse_password" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < "$template" > "$temporary"

if ln -- "$temporary" "$target"; then
  printf 'Created %s with deployment settings and initial administrator credentials.\n' "$target"
elif [[ ! -f "$target" ]]; then
  exit 1
fi
