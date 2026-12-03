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

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HOOK_SRC="$SCRIPT_DIR/hooks"
INSIGHT_DIR="${AGENT_INSIGHT_HOME:-${AGENT_INSIGHT_DIR:-$HOME/.agent-insight}}"
TRAE_HOOK_DIR="$INSIGHT_DIR/trae-hooks"
TRAE_CN_DIR="${AGENT_INSIGHT_TRAE_CONFIG_DIR:-$HOME/.trae-cn}"
TRAE_SPOOL="${AGENT_INSIGHT_TRAE_SETUP_SPOOL:-$INSIGHT_DIR/otel_data/trae}"

echo "🚀 Agent Insight TRAE Collector — Setup"
echo "=========================================="

# Dependency check
if ! command -v python3 &>/dev/null; then
  echo "❌ python3 未安装。Hook 脚本依赖 python3 解析 JSON。"
  echo "   请安装: sudo apt install python3 或 brew install python3"
  exit 1
fi

# Step 1: Copy hook scripts
echo "📁 Installing hook scripts to $TRAE_HOOK_DIR..."
mkdir -p "$TRAE_HOOK_DIR/scripts" "$TRAE_HOOK_DIR/lib"
cp "$HOOK_SRC/scripts/"*.sh "$TRAE_HOOK_DIR/scripts/"
cp "$HOOK_SRC/lib/"*.sh "$HOOK_SRC/lib/"*.py "$TRAE_HOOK_DIR/lib/"
cp "$HOOK_SRC/hooks.json" "$TRAE_HOOK_DIR/hooks.json"
chmod +x "$TRAE_HOOK_DIR/scripts/"*.sh
echo "   ✅ Hook scripts installed"

# Step 2: Create TRAE hooks.json
echo "📝 Creating TRAE hook configuration..."
python3 "$HOOK_SRC/lib/merge_config.py" "$HOOK_SRC/hooks.json" "$TRAE_CN_DIR/hooks.json" "$TRAE_HOOK_DIR"
echo "   ✅ TRAE hooks.json created at $TRAE_CN_DIR/hooks.json"

# Step 3: Ensure spool directory
echo "📂 Ensuring spool directories..."
mkdir -p "$TRAE_SPOOL"
mkdir -p "$INSIGHT_DIR/logs"
echo "   ✅ Spool directory: $TRAE_SPOOL"

echo ""
echo "🎉 Setup complete!"
echo ""
echo "📋 Summary:"
echo "   Hook scripts:  $TRAE_HOOK_DIR/"
echo "   TRAE config:   $TRAE_CN_DIR/hooks.json"
echo "   Spool dir:     $TRAE_SPOOL"
echo ""
echo "⚠️  后续步骤:"
echo "   1. 重启 TRAE IDE 使 Hook 生效"
echo "   2. 日志查看（分两部分）："
echo "      - TRAE IDE Hook 日志：TRAE 设置 → Hooks → 运行日志"
echo "      - 插件日志：输出面板 (Ctrl+Shift+U) → 选择 Agent Insight 频道"
echo "   3. 在 Trae 设置中启用全局 Hooks，并选择本地自动运行。"
