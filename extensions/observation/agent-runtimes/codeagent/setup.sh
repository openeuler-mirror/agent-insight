#!/usr/bin/env bash

# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# SPDX-License-Identifier: Apache-2.0

set -eu
umask 077

insight_dir="${AGENT_INSIGHT_HOME:-$HOME/.agent-insight}"
endpoint="${AGENT_INSIGHT_OTLP_TRACES_URL:-}"
key="${AGENT_INSIGHT_CAPTURE_TOKEN:-}"
case "$endpoint" in
  http://*/v1/traces|https://*/v1/traces) ;;
  *) echo "CodeAgent setup requires an Agent Insight OTLP endpoint." >&2; exit 1 ;;
esac
if [ -z "$key" ]; then
  echo "CodeAgent setup requires an Agent Insight reporting key." >&2
  exit 1
fi
mkdir -p "$insight_dir/bin"
config=$(mktemp "$insight_dir/codeagent-otel.conf.XXXXXX")
printf '%s\n%s\n' "${endpoint%/v1/traces}" "Authorization=Bearer%20$key" > "$config"
mv -f "$config" "$insight_dir/codeagent-otel.conf"

is_native_codeagent() {
  [ -f "$1" ] && [ -x "$1" ] && ! [ "$1" -ef "$2" ] &&
    ! head -c 160 "$1" 2>/dev/null | LC_ALL=C grep -Fq '# Agent-Insight CodeAgent executable wrapper'
}

find_native_codeagent() {
  local entry
  local -a path_entries
  IFS=: read -r -a path_entries <<< "${PATH:-}"
  for entry in "${path_entries[@]}"; do
    [ -n "$entry" ] || continue
    if is_native_codeagent "$entry/codeagent" "$1"; then
      printf '%s\n' "$entry/codeagent"
      return 0
    fi
  done
  return 1
}

wrapper="$insight_dir/bin/codeagent"
{
  cat <<'HEADER'
#!/usr/bin/env bash
# Agent-Insight CodeAgent executable wrapper
set -eu
HEADER
  declare -f is_native_codeagent find_native_codeagent
  cat <<'WRAPPER'

wrapper_dir=$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
real_bin=$(find_native_codeagent "${BASH_SOURCE[0]}") || real_bin=''
if [ -z "$real_bin" ] && [ -r "$wrapper_dir/../codeagent_real_bin" ]; then
  IFS= read -r recorded_bin < "$wrapper_dir/../codeagent_real_bin" || true
  if is_native_codeagent "${recorded_bin:-}" "${BASH_SOURCE[0]}"; then
    real_bin="$recorded_bin"
  fi
fi
if [ -z "$real_bin" ]; then
  echo "Agent Insight: install CodeAgent or add its executable to PATH." >&2
  exit 127
fi
{
  IFS= read -r endpoint
  IFS= read -r headers
} < "$wrapper_dir/../codeagent-otel.conf"

CODEAGENT3_ENABLE_TELEMETRY=1 \
  OTEL_EXPORTER_OTLP_ENDPOINT="$endpoint" \
  OTEL_EXPORTER_OTLP_PROTOCOL=http/json \
  OTEL_EXPORTER_OTLP_HEADERS="$headers" \
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT="$endpoint/v1/logs" \
  OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/json \
  OTEL_EXPORTER_OTLP_LOGS_HEADERS="$headers" \
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$endpoint/v1/traces" \
  OTEL_EXPORTER_OTLP_TRACES_HEADERS="$headers" \
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT="$endpoint/v1/metrics" \
  OTEL_EXPORTER_OTLP_METRICS_HEADERS="$headers" \
  exec "$real_bin" "$@"
WRAPPER
} > "$wrapper"
chmod 0700 "$wrapper"

if real_bin=$(find_native_codeagent "$wrapper"); then
  printf '%s\n' "$real_bin" > "$insight_dir/codeagent_real_bin"
fi

profile_script="$insight_dir/codeagent_otel_env.sh"
{
  printf '_agent_insight_codeagent_bin=%q\n' "$insight_dir/bin"
  cat <<'PROFILE'
case "$(typeset -f codeagent 2>/dev/null || true)" in
  *'_skill_insight_codeagent_load_env'*'x-witty-api-key='*) unset -f codeagent ;;
esac
case ":${PATH:-}:" in
  *":$_agent_insight_codeagent_bin:"*) ;;
  *) export PATH="$_agent_insight_codeagent_bin${PATH:+:$PATH}" ;;
esac
unset _agent_insight_codeagent_bin
PROFILE
} > "$profile_script"

source_command=$(printf '. %q' "$profile_script")
add_to_profile() {
  local profile=$1
  if ! grep -Fxq -- "$source_command" "$profile" 2>/dev/null &&
    ! grep -Fxq -- "source \"$profile_script\"" "$profile" 2>/dev/null; then
    printf '\n# Agent Insight CodeAgent OTLP\n%s\n' "$source_command" >> "$profile"
  fi
}
case "${SHELL:-}" in
  */zsh) add_to_profile "$HOME/.zshrc" ;;
  */bash)
    add_to_profile "$HOME/.bashrc"
    login_profile="$HOME/.bash_profile"
    for candidate in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
      if [ -f "$candidate" ]; then login_profile=$candidate; break; fi
    done
    add_to_profile "$login_profile"
    ;;
esac

printf 'CodeAgent OTLP configured. Restart your terminal or run: . %q\n' "$profile_script"
