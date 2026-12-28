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
signing_name=EVALUATION_BENCHMARK_SIGNING_KEY

random_secret() {
  od -An -v -N "${1:-24}" -tx1 /dev/urandom | tr -d '[:space:]'
}

key_line() {
  awk -v key="$2" '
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

is_current() {
  [[ -f "$target" && $(key_line "$target" "$key_name") == -1 && $(key_line "$target" "$signing_name") == -1 ]] &&
    awk -F '[[:space:]]*=' '
      {
        name = $1
        sub(/^[[:space:]]*(export[[:space:]]+)?/, "", name)
        if (name ~ /^OBS_(URL|BUCKET|ACCESS_KEY|SECRET_KEY|REGION|SECURE|TLS_VERIFY)$/) next
        if (NF > 1 && name ~ /^(OBS_[A-Z_]+|WEB_BIND_HOST|PLATFORM_LOCAL_ACCOUNT_ORIGIN)$/) legacy = 1
      }
      END { exit legacy ? 1 : 0 }
    ' "$target"
}

if is_current; then exit 0; fi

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

if is_current; then exit 0; fi

input="$template"
if [[ -f "$target" ]]; then
  input="$target"
fi
replacement_line=$(key_line "$input" "$key_name")
signing_line=$(key_line "$input" "$signing_name")
if [[ "$signing_line" != -1 ]]; then
  signing_key=$(random_secret 32)
  [[ "$signing_key" =~ ^[0-9a-f]{64}$ ]] || exit 1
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
  # Rewrite assignments under the same lock as key initialization, without evaluating the file.
  NEW_KEY=${encryption_key:-} SIGNING_KEY=${signing_key:-} awk -v key="$key_name" -v keyline="$replacement_line" \
    -v signing="$signing_name" -v signingline="$signing_line" '
  BEGIN {
    rename["OBS_PORT"] = "API_PORT"
    rename["OBS_HOST"] = "API_HOST"
    rename["OBS_TOKEN"] = "PLATFORM_BOOTSTRAP_TOKEN"
    rename["OBS_INSTANCE_ID"] = "API_INSTANCE_ID"
    rename["OBS_LEASE_MS"] = "WORKER_LEASE_MS"
    rename["OBS_WORK_FALLBACK_MS"] = "WORKER_FALLBACK_MS"
    rename["OBS_ARTIFACT_DIRECTORY"] = "PLATFORM_ARTIFACT_DIRECTORY"
    rename["OBS_LOG_DIRECTORY"] = "PLATFORM_LOG_DIRECTORY"
    rename["OBS_MAX_BODY_BYTES"] = "OBSERVATION_MAX_BODY_BYTES"
    rename["WEB_BIND_HOST"] = "WEB_HOST"
    rename["PLATFORM_LOCAL_ACCOUNT_ORIGIN"] = "PLATFORM_PUBLIC_URL"
    rename["OBS_LOG_LEVEL"] = "LOG_LEVEL"
    rename["OBS_LOG_MAX_FILE_BYTES"] = "LOG_MAX_FILE_BYTES"
    rename["OBS_LOG_MAX_TOTAL_BYTES"] = "LOG_MAX_TOTAL_BYTES"
    rename["OBS_LOG_RETENTION_DAYS"] = "LOG_RETENTION_DAYS"
    rename["OBS_CLICKHOUSE_URL"] = "CLICKHOUSE_URL"
    rename["OBS_CLICKHOUSE_USER"] = "CLICKHOUSE_USER"
    rename["OBS_CLICKHOUSE_DATABASE"] = "CLICKHOUSE_DATABASE"
    rename["OBS_CLICKHOUSE_PASSWORD"] = "CLICKHOUSE_PASSWORD"
    rename["OBS_TRANSACTIONAL_ADAPTER"] = "STORAGE_TRANSACTIONAL_ADAPTER"
    rename["OBS_ANALYTICAL_ADAPTER"] = "STORAGE_ANALYTICAL_ADAPTER"
    rename["OBS_ARTIFACT_ADAPTER"] = "STORAGE_ARTIFACT_ADAPTER"
    rename["OBS_CACHE_ADAPTER"] = "STORAGE_CACHE_ADAPTER"
  }
  {
    lines[NR] = $0
    if ($0 !~ /^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z_0-9]*[[:space:]]*=/) next
    name = $0
    sub(/^[[:space:]]*(export[[:space:]]+)?/, "", name)
    sub(/[[:space:]]*=.*/, "", name)
    names[NR] = name
    v = $0
    sub(/^[^=]*=[[:space:]]*/, "", v)
    sub(/[[:space:]]+#.*$/, "", v)
    sub(/[[:space:]]+$/, "", v)
    if (v ~ /^#/) v = ""
    gsub(/^["\047]|["\047]$/, "", v)
    values[name] = v
  }
  END {
    adapter = values["STORAGE_TRANSACTIONAL_ADAPTER"]
    if (!adapter) adapter = values["OBS_TRANSACTIONAL_ADAPTER"]
    if (!adapter && values["OBS_DATABASE_URL"] ~ /^mariadb:/) adapter = "mariadb"
    db = (adapter == "opengauss" ? "OPENGAUSS_URL" : adapter == "mariadb" ? "MARIADB_URL" : "POSTGRESQL_URL")
    if (values["MARIADB_URL"]) db = "MARIADB_URL"
    if (values["OPENGAUSS_URL"]) db = "OPENGAUSS_URL"
    if (values["POSTGRESQL_URL"]) db = "POSTGRESQL_URL"
    rename["OBS_DATABASE_URL"] = db
    for (old in rename) {
      target = rename[old]
      if (!(old in values)) continue
      if (!(target in values) || (!length(values[target]) && length(values[old]))) replace[target] = old
    }
    for (i = 1; i <= NR; i++) {
      name = names[i]
      line = lines[i]
      if (i == keyline) line = key "=" ENVIRON["NEW_KEY"]
      if (i == signingline) line = signing "=" ENVIRON["SIGNING_KEY"]
      if (name in rename) {
        if (!(rename[name] in replace)) continue
        sub(name, rename[name], line)
      } else if (name in replace) continue
      print line
    }
    if (keyline == 0) print key "=" ENVIRON["NEW_KEY"]
    if (signingline == 0) print signing "=" ENVIRON["SIGNING_KEY"]
  }' "$target" > "$temporary"
  if ! cmp -s "$target" "$temporary"; then
    mv -- "$temporary" "$target"
    temporary=''
    printf 'Updated deployment settings in %s.\n' "$target"
  fi
  exit 0
fi

offline_db=''
if grep -q '^DB_ADMIN_PASSWORD=$' "$template"; then
  offline_db=$(awk -F= '$1=="STORAGE_TRANSACTIONAL_ADAPTER"{print $2}' "$template")
  app_password="Db7!$(random_secret | cut -c1-22)"
  admin_password="Db8!$(random_secret | cut -c1-22)"
fi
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
    if [[ "$number" == "$signing_line" ]]; then
      printf '%s=%s\n' "$signing_name" "$signing_key"
      continue
    fi
    case "$line" in
      PLATFORM_BOOTSTRAP_TOKEN=) printf 'PLATFORM_BOOTSTRAP_TOKEN=%s\n' "$token" ;;
      PLATFORM_LOCAL_ACCOUNT_PASSWORD=) printf 'PLATFORM_LOCAL_ACCOUNT_PASSWORD=%s\n' "$password" ;;
      POSTGRES_ADMIN_PASSWORD=) printf 'POSTGRES_ADMIN_PASSWORD=%s\n' "$(random_secret)" ;;
      POSTGRESQL_URL=)
        if grep -q '^POSTGRES_ADMIN_PASSWORD=$' "$template"; then
          printf 'POSTGRESQL_URL=postgresql://agent_insight:%s@postgresql:5432/agent_insight\n' "$(random_secret)"
        else printf '%s\n' "$line"; fi ;;
      DB_ADMIN_PASSWORD=) printf 'DB_ADMIN_PASSWORD=%s\n' "$admin_password" ;;
      DB_APP_PASSWORD=) printf 'DB_APP_PASSWORD=%s\n' "$app_password" ;;
      MARIADB_URL=)
        if [[ $offline_db == mariadb ]]; then
          printf 'MARIADB_URL=mariadb://agent_insight:%s@mariadb:3306/agent_insight?sslmode=disable\n' "$app_password"
        else printf '%s\n' "$line"; fi ;;
      OPENGAUSS_URL=)
        if [[ $offline_db == opengauss ]]; then
          printf 'OPENGAUSS_URL=postgresql://agent_insight:%s@opengauss:5432/agent_insight\n' "$app_password"
        else printf '%s\n' "$line"; fi ;;
      CLICKHOUSE_USER=) printf 'CLICKHOUSE_USER=%s\n' "$clickhouse_user" ;;
      CLICKHOUSE_PASSWORD=) printf 'CLICKHOUSE_PASSWORD=%s\n' "$clickhouse_password" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$template"
  if [[ "$replacement_line" == 0 ]]; then
    printf '%s=%s\n' "$key_name" "$encryption_key"
  fi
  if [[ "$signing_line" == 0 ]]; then
    printf '%s=%s\n' "$signing_name" "$signing_key"
  fi
} > "$temporary"

if ln -- "$temporary" "$target"; then
  printf 'Created %s with deployment settings and initial administrator credentials.\n' "$target"
elif ! is_current; then
  exit 1
fi
