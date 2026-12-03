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

cat > "$insight_dir/bin/codeagent" <<'WRAPPER'
#!/usr/bin/env bash
set -eu

wrapper_dir=$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
clean_path=""
IFS=: read -r -a path_entries <<< "${PATH:-}"
for entry in "${path_entries[@]}"; do
  case "$entry" in "$wrapper_dir"|"$wrapper_dir/"|"") continue ;; esac
  if [ "$entry/codeagent" -ef "${BASH_SOURCE[0]}" ]; then continue; fi
  clean_path="${clean_path:+$clean_path:}$entry"
done
real_bin="$(PATH="$clean_path" type -P codeagent 2>/dev/null || true)"
if [ -z "$real_bin" ] && [ -r "$wrapper_dir/../codeagent_real_bin" ]; then
  IFS= read -r recorded_bin < "$wrapper_dir/../codeagent_real_bin" || true
  if [ -x "${recorded_bin:-}" ] && ! [ "$recorded_bin" -ef "${BASH_SOURCE[0]}" ]; then
    real_bin="$recorded_bin"
  fi
fi
if [ -z "$real_bin" ] || [ "$real_bin" -ef "${BASH_SOURCE[0]}" ]; then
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
chmod 0700 "$insight_dir/bin/codeagent"

clean_path=""
IFS=: read -r -a path_entries <<< "${PATH:-}"
for entry in "${path_entries[@]}"; do
  case "$entry" in "$insight_dir/bin"|"$insight_dir/bin/"|"") continue ;; esac
  if [ "$entry/codeagent" -ef "$insight_dir/bin/codeagent" ]; then continue; fi
  clean_path="${clean_path:+$clean_path:}$entry"
done
real_bin="$(PATH="$clean_path" type -P codeagent 2>/dev/null || true)"
if [ -n "$real_bin" ] && ! [ "$real_bin" -ef "$insight_dir/bin/codeagent" ]; then
  printf '%s\n' "$real_bin" > "$insight_dir/codeagent_real_bin"
fi

profile_script="$insight_dir/codeagent_otel_env.sh"
{
  printf '_agent_insight_codeagent_bin=%q\n' "$insight_dir/bin"
  cat <<'PROFILE'
unalias codeagent 2>/dev/null || true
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
