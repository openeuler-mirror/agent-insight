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

if [[ -L "$target" ]]; then
  target=$(realpath -- "$target")
fi

key_name=PLATFORM_SETTINGS_ENCRYPTION_KEY

key_line() {
  awk -v key="$key_name" '
    BEGIN { assignment = "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=[[:space:]]*" }
    $0 ~ assignment {
      value = $0
      sub(assignment, "", value)
      sub(/[[:space:]]*(#.*)?$/, "", value)
      line = (value == "" || value == "\"\"" || value == "\047\047") ? NR : -1
    }
    END { print line + 0 }
  ' "$1"
}

if [[ -f "$target" && $(key_line "$target") == -1 ]]; then
  exit 0
fi

mkdir -p -- "$(dirname -- "$target")"
lock="$target.init.lock"
attempt=0
until mkdir -- "$lock" 2>/dev/null; do
  if (( attempt >= 100 )); then
    printf 'Timed out waiting to initialize %s.\n' "$target" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done

temporary=''
cleanup() {
  if [[ -n "$temporary" ]]; then
    rm -f -- "$temporary"
  fi
  rmdir -- "$lock"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

input="$template"
if [[ -f "$target" ]]; then
  input="$target"
fi
replacement_line=$(key_line "$input")

if [[ "$input" == "$target" && "$replacement_line" == -1 ]]; then
  exit 0
fi

if [[ "$replacement_line" != -1 ]]; then
  encryption_key=${PLATFORM_SETTINGS_ENCRYPTION_KEY:-$(head -c 32 /dev/urandom | base64 | tr -d '\n')}
  if ! [[ "$encryption_key" =~ ^[A-Za-z0-9+/]{43}=$ ]]; then
    printf '%s must be a Base64-encoded 32-byte key.\n' "$key_name" >&2
    exit 1
  fi
fi

temporary=$(mktemp "$target.XXXXXX")

if [[ -f "$target" ]]; then
  cp -p -- "$target" "$temporary"
  number=0
  {
    while IFS= read -r line || [[ -n "$line" ]]; do
      number=$((number + 1))
      if [[ "$number" == "$replacement_line" ]]; then
        printf '%s=%s\n' "$key_name" "$encryption_key"
      else
        printf '%s\n' "$line"
      fi
    done < "$target"
    if [[ "$replacement_line" == 0 ]]; then
      printf '%s=%s\n' "$key_name" "$encryption_key"
    fi
  } > "$temporary"
  mv -- "$temporary" "$target"
  temporary=''
  printf 'Added %s to %s.\n' "$key_name" "$target"
  exit 0
fi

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

{
  number=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    if [[ "$number" == "$replacement_line" ]]; then
      printf '%s=%s\n' "$key_name" "$encryption_key"
      continue
    fi
    case "$line" in
      OBS_TOKEN=) printf 'OBS_TOKEN=%s\n' "$token" ;;
      PLATFORM_LOCAL_ACCOUNT_PASSWORD=) printf 'PLATFORM_LOCAL_ACCOUNT_PASSWORD=%s\n' "$password" ;;
      CLICKHOUSE_USER=) printf 'CLICKHOUSE_USER=%s\n' "$clickhouse_user" ;;
      CLICKHOUSE_PASSWORD=) printf 'CLICKHOUSE_PASSWORD=%s\n' "$clickhouse_password" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$template"
  if [[ "$replacement_line" == 0 ]]; then
    printf '%s=%s\n' "$key_name" "$encryption_key"
  fi
} > "$temporary"

if ln -- "$temporary" "$target"; then
  printf 'Created %s with deployment settings and initial administrator credentials.\n' "$target"
elif [[ ! -f "$target" || $(key_line "$target") != -1 ]]; then
  exit 1
fi
