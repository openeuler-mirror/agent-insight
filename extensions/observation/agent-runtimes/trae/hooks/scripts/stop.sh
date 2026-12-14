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
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/../lib/common.sh"
source "$SCRIPT_DIR/subagent-detect.sh"

INPUT=$(cat)
debug_raw_input "$INPUT" "Stop"
SESSION_ID=$(echo "$INPUT" | json_extract_string ".session_id")
AGENT_ID=$(echo "$INPUT" | json_extract_string ".agent_id")
AGENT_TYPE=$(echo "$INPUT" | json_extract_string ".agent_type")
LAST_MSG=$(echo "$INPUT" | json_extract_string ".last_assistant_message")
TEXT_CONTENT=$(echo "$INPUT" | json_extract_string ".text_content")
LOOP_COUNT=$(echo "$INPUT" | json_extract_string ".loop_count")
STOP_ACTIVE=$(echo "$INPUT" | json_extract_string ".stop_hook_active")
[ -z "$SESSION_ID" ] && exit 0

# Prefer text_content, fall back to last_assistant_message
FULL_MSG="${TEXT_CONTENT:-$LAST_MSG}"

# Truncate and redact (20000 chars max for final result, 2000 for llm trace)
SAFE_MSG=$(truncate_str "$FULL_MSG" 20000)
SAFE_MSG=$(redact_text "$SAFE_MSG")
ESCAPED_MSG=$(json_escape "$SAFE_MSG")

# --- agent.response (always) ---
write_spool \
  "agent.response" \
  "$SESSION_ID" \
  "$SESSION_ID" \
  "" \
  "{\"finalResult\": \"$ESCAPED_MSG\", \"length\": ${#SAFE_MSG}, \"loopCount\": ${LOOP_COUNT:-0}, \"stopActive\": ${STOP_ACTIVE:-false}}" \
  "$AGENT_ID" \
  "$AGENT_TYPE"

# --- agent.session.stop (marks session as complete for upload dedup) ---
write_spool \
  "agent.session.stop" \
  "$SESSION_ID" \
  "$SESSION_ID" \
  "" \
  "{\"reason\": \"stop-hook\", \"loopCount\": ${LOOP_COUNT:-0}, \"resultLength\": ${#SAFE_MSG}}" \
  "$AGENT_ID" \
  "$AGENT_TYPE"

# --- subagent.end if this session is a sub-agent ---
PARENT_ID=$(get_parent_id "$SESSION_ID")
if [ -n "$PARENT_ID" ]; then
  write_spool "agent.subagent.end" "$SESSION_ID" "$SESSION_ID" "$PARENT_ID" "{\"parent_session_id\": \"$PARENT_ID\"}" "$AGENT_ID" "$AGENT_TYPE"
fi

# Unregister from subagent tracking
unregister_session "$SESSION_ID"
exit 0
