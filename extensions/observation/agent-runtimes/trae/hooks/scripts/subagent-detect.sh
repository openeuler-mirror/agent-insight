#!/bin/bash
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set +e
# ============================================================================
# Agent Insight TRAE Collector — SubAgent Relationship Detector
# Sourced by session-start.sh and stop.sh.
#
# Detection strategy (two-tier):
#   1. agent_type heuristic: sessions whose agent_type does NOT end with
#      "_agent" (e.g. "solo_agent") are candidate parents.
#      Sessions with agent_type ending in "_agent" are subagents.
#   2. Timing fallback: if no candidate parent by type, use the most recently
#      started active session.
#
# File locking (flock) ensures correctness under concurrent subagent starts.
# ============================================================================

SUBAGENT_STATE_FILE="${TRAE_SUBAGENT_STATE_FILE:-${HOME}/.agent-insight/trae-subagent-state.json}"
SUBAGENT_LOCK_FILE="${SUBAGENT_STATE_FILE}.lock"
# Sessions inactive for > 30 minutes are considered stale
_SUBAGENT_STALE_SECONDS="${TRAE_SUBAGENT_STALE_SECONDS:-1800}"

# Initialize state file if needed (with flock)
init_subagent_state() {
  if [ ! -f "$SUBAGENT_STATE_FILE" ]; then
    (
      flock -x 200 2>/dev/null || true
      if [ ! -f "$SUBAGENT_STATE_FILE" ]; then
        printf '{"activeSessions":{},"relationships":[]}' > "$SUBAGENT_STATE_FILE"
      fi
    ) 200>"$SUBAGENT_LOCK_FILE" 2>/dev/null
    # If flock not available, fallback without locking
    if [ ! -f "$SUBAGENT_STATE_FILE" ]; then
      printf '{"activeSessions":{},"relationships":[]}' > "$SUBAGENT_STATE_FILE"
    fi
  fi
}

# Clean up stale sessions (> stale_seconds since last update)
_cleanup_stale() {
  local state="$1"
  local cutoff=$(( $(date +%s) - _SUBAGENT_STALE_SECONDS ))
  echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
active = data.get('activeSessions', {})
def ts_of(v):
    return v if isinstance(v, (int, float)) else v.get('ts', 0) if isinstance(v, dict) else 0
stale = [sid for sid, v in active.items() if ts_of(v) < $cutoff]
for sid in stale:
    del active[sid]
data['activeSessions'] = dict(sorted(active.items(), key=lambda item: ts_of(item[1]))[-511:])
data['relationships'] = [r for r in data.get('relationships', []) if r.get('ts', 0) >= $cutoff][-511:]
json.dump(data, sys.stdout)
" 2>/dev/null
}

# Register a new session; detect if it's a sub-agent
# Returns: parent_session_id (or empty if root session)
# Arguments: $1=session_id, $2=agent_type
register_session() {
  local session_id="$1"
  local agent_type="${2:-}"
  init_subagent_state

  local state
  state=$(cat "$SUBAGENT_STATE_FILE" 2>/dev/null || echo '{"activeSessions":{},"relationships":[]}')
  state=$(_cleanup_stale "$state")

  local now_ts; now_ts=$(date +%s)
  state=$(echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
data.setdefault('activeSessions', {})
# 状态升级为 dict：{ts, agent_type}（旧格式为纯数字，读取处兼容）
data['activeSessions']['$session_id'] = {'ts': $now_ts, 'agent_type': '$agent_type'}
json.dump(data, sys.stdout)
" 2>/dev/null)

  local parent=""
  # 主会话（solo_agent 或非 *_agent 结尾）永远是 root，不需要 parent。
  # 修复：此前对任何会话都做时序 parent 判定，快速连续新建多个主会话时
  # 后建会话被误判为前一会话的子 agent（实测 3 连开会话 2/3 被标 subagent.start）
  if [ -z "$agent_type" ] || [ "$agent_type" = "solo_agent" ] || ! echo "$agent_type" | grep -q '_agent$'; then
    echo "$state" > "$SUBAGENT_STATE_FILE" 2>/dev/null
    echo ""
    return 0
  fi

  # 子 agent 类型（*_agent 结尾）：按时序找最近 active 非 child 会话作 parent
  parent=$(echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
active = data.get('activeSessions', {})
rels = data.get('relationships', [])
def ts_of(v):
    return v if isinstance(v, (int, float)) else v.get('ts', 0) if isinstance(v, dict) else 0
sorted_sessions = sorted(active.items(), key=lambda x: ts_of(x[1]), reverse=True)
for sid, v in sorted_sessions:
    if sid == '$session_id':
        continue
    is_child = any(r.get('child') == sid for r in rels)
    if is_child:
        continue
    print(sid)
    break
" 2>/dev/null)

  if [ -n "$parent" ] && [ "$parent" != "$session_id" ]; then
    final_state=$(echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
rels = data.get('relationships', [])
# Avoid duplicate
already = any(r.get('parent') == '$parent' and r.get('child') == '$session_id' for r in rels)
if not already:
    rels.append({'parent': '$parent', 'child': '$session_id', 'ts': $now_ts})
data['relationships'] = rels
json.dump(data, sys.stdout)
" 2>/dev/null)
  else
    final_state="$state"
  fi

  # Write back (with flock)
  (
    flock -x 200 2>/dev/null && printf '%s' "$final_state" > "$SUBAGENT_STATE_FILE"
  ) 200>"$SUBAGENT_LOCK_FILE" 2>/dev/null || printf '%s' "$final_state" > "$SUBAGENT_STATE_FILE"

  echo "$parent"
}

# Unregister a session when it ends
unregister_session() {
  local session_id="$1"
  init_subagent_state

  local state
  state=$(cat "$SUBAGENT_STATE_FILE" 2>/dev/null) || return

  local new_state
  new_state=$(echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
active = data.get('activeSessions', {})
if '$session_id' in active:
    del active['$session_id']
data['activeSessions'] = active
json.dump(data, sys.stdout)
" 2>/dev/null)

  (
    flock -x 200 2>/dev/null && printf '%s' "$new_state" > "$SUBAGENT_STATE_FILE"
  ) 200>"$SUBAGENT_LOCK_FILE" 2>/dev/null || printf '%s' "$new_state" > "$SUBAGENT_STATE_FILE"
}

# Get parent_id for a session (if it's a subagent)
get_parent_id() {
  local session_id="$1"
  init_subagent_state
  local state
  state=$(cat "$SUBAGENT_STATE_FILE" 2>/dev/null) || return
  echo "$state" | python3 -c "
import sys, json
data = json.load(sys.stdin)
rels = data.get('relationships', [])
for r in rels:
    if r.get('child') == '$session_id':
        print(r.get('parent', ''))
        break
" 2>/dev/null
}
