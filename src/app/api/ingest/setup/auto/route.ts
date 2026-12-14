/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { SETUP_BASH_HOME, SETUP_POWERSHELL_HOME } from '@/lib/ingest/setup/home';
import { NextResponse } from 'next/server';

import { configuredQoderJetBrainsPackageUrl } from '@/lib/ingest/qoder-plugin-release';
import { INFERENCE_PROXY_UNIX_SETUP_BLOCK, INFERENCE_PROXY_WINDOWS_SETUP_BLOCK } from '../inference-proxy-setup';
import {
  CODEAGENT_UNIX_SETUP_BLOCK,
  CODEAGENT_WINDOWS_SETUP_BLOCK,
} from '../codeagent-setup';
import {
  ACTRAIL_UNIX_SETUP_BLOCK,
  ACTRAIL_WINDOWS_SETUP_BLOCK,
} from '../actrail-setup';
import { getAgentInsightClientPackageSpec, getAgentInsightRasBashInstaller, getAgentInsightClientBashInstaller } from '@/lib/ingest/setup-package';
import { DIFY_BASH_SETUP_FUNCTION, DIFY_WINDOWS_SETUP, difySetupScript } from '@/lib/ingest/setup/dify';
import {
    parseFrameworks,
    resolveInstallProfile,
    type GoalPlusHost,
} from '@/lib/ingest/setup/install-profile';

function bashDoubleQuoted(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`');
}

function powerShellDoubleQuoted(value: string): string {
    return value.replace(/`/g, '``').replace(/"/g, '`"').replace(/\$/g, '`$');
}

function detectPlatform(request: Request): 'windows' | 'unix' {
    const userAgent = request.headers.get('user-agent') || '';
    const platformHeader = request.headers.get('x-platform') || '';
    
    if (platformHeader) {
        return platformHeader.toLowerCase() === 'windows' ? 'windows' : 'unix';
    }
    
    if (/windows|win32|win64/i.test(userAgent)) {
        return 'windows';
    }
    
    return 'unix';
}

function normalizeMctsUpstream(raw: string | null): string {
    const value = (raw || 'http://127.0.0.1:8787').trim();
    if (!value || value.length > 2048 || /[\0\r\n]/.test(value)) throw new Error('Invalid MCTS xGovernor upstream URL');
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
        throw new Error('MCTS xGovernor upstream must be an HTTP(S) URL without credentials');
    }
    return parsed.toString().replace(/\/+$/, '');
}

export async function GET(request: Request) {
    const { searchParams } = new URL(request.url);
    const apiKey = searchParams.get('apiKey');
    const hostParam = searchParams.get('host');
    const rawFrameworks = searchParams.get('frameworks');
    const installProfile = resolveInstallProfile(parseFrameworks(rawFrameworks));
    const preselected = installProfile.effectiveFrameworks;
    const llamaIndexVenv = (searchParams.get('llamaindexVenv') || '')
        .replace(/[\0\r\n]/g, '')
        .trim()
        .slice(0, 2048);
    const requestedPythonMode = searchParams.get('llamaindexPython');
    const llamaIndexPythonMode = requestedPythonMode === 'global' || requestedPythonMode === 'venv'
        ? requestedPythonMode
        : 'auto';
    let mctsUpstream: string;
    try {
        mctsUpstream = normalizeMctsUpstream(searchParams.get('mctsUpstream'));
    } catch (error) {
        return new NextResponse(error instanceof Error ? error.message : 'Invalid MCTS xGovernor upstream URL', {
            status: 400,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
    }

    if (!apiKey || !hostParam) {
        return new NextResponse('Missing required parameters: apiKey and host', {
            status: 400,
            headers: {
                'Content-Type': 'text/plain',
            },
        });
    }

    const requestHost = request.headers.get('host') || '127.0.0.1:3000';
    const protocol = request.headers.get('x-forwarded-proto') || 'http';
    
    // Detect base path from request URL
    const requestUrl = new URL(request.url);
    const basePath = requestUrl.pathname.replace(/\/api\/(?:ingest\/)?setup\/auto\/?$/, '');
    
    const baseUrl = `${protocol}://${requestHost}${basePath}`;
    const platform = detectPlatform(request);
    if (preselected.some(item => item.value === 'dify') && (preselected.length === 1 || platform === 'windows')) {
        return new NextResponse(difySetupScript(baseUrl, apiKey, platform), {
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
    }

    if (platform === 'windows') {
        return generatePowerShellScript(
            baseUrl,
            hostParam,
            apiKey,
            preselected,
            llamaIndexVenv,
            llamaIndexPythonMode,
            mctsUpstream,
            installProfile.goalPlusHosts,
            installProfile.autoAddedFrameworks.map(framework => framework.value),
        );
    }
    
    return generateBashScript(
        baseUrl,
        hostParam,
        apiKey,
        preselected,
        llamaIndexVenv,
        llamaIndexPythonMode,
        mctsUpstream,
        installProfile.goalPlusHosts,
        installProfile.autoAddedFrameworks.map(framework => framework.value),
    );
}

function generateBashScript(
    baseUrl: string,
    hostParam: string,
    apiKey: string,
    preselected: { value: string; label: string }[],
    llamaIndexVenv: string,
    llamaIndexPythonMode: string,
    mctsUpstream: string,
    goalPlusHosts: GoalPlusHost[],
    autoAddedFrameworks: string[],
): NextResponse {
    const qoderJetBrainsPackageUrl = configuredQoderJetBrainsPackageUrl();
    const packageSpec = getAgentInsightClientPackageSpec();
    const selectedFrameworks = preselected.map(framework => framework.value).join(',');
    const frameworksPreselected = preselected.length > 0;
    const script = `#!/bin/bash
${SETUP_BASH_HOME}
# =============================================================================
# Agent-insight Auto Setup (Non-Interactive)
# =============================================================================

AGENT_INSIGHT_HOST="${bashDoubleQuoted(hostParam)}"
AGENT_INSIGHT_BASE_URL="${bashDoubleQuoted(baseUrl)}"
AGENT_INSIGHT_API_KEY="${bashDoubleQuoted(apiKey)}"
MCTS_XGOVERNOR_UPSTREAM="${bashDoubleQuoted(mctsUpstream)}"
SETUP_WORKING_DIR="$PWD"
GOAL_PLUS_HOSTS="${bashDoubleQuoted(goalPlusHosts.join(','))}"
AUTO_ADDED_FRAMEWORKS="${bashDoubleQuoted(autoAddedFrameworks.join(','))}"
AGENT_INSIGHT_PACKAGE_SPEC="${bashDoubleQuoted(packageSpec)}"
QODER_JETBRAINS_RELEASE_URL="${bashDoubleQuoted(qoderJetBrainsPackageUrl)}"

${DIFY_BASH_SETUP_FUNCTION}
${getAgentInsightRasBashInstaller()}
${getAgentInsightClientBashInstaller()}

echo "🚀 Fetching Agent-insight telemetry components from $AGENT_INSIGHT_BASE_URL..."

# 0. Check Node.js version
if ! command -v node &> /dev/null; then
    echo "❌ Error: Node.js is not installed."
    echo "   Agent-insight requires Node.js 20 or higher."
    echo "   Please install Node.js: https://nodejs.org/"
    exit 1
fi

NODE_VERSION=$(node -v 2>/dev/null | sed "s/v//")
NODE_MAJOR=$(echo "$NODE_VERSION" | cut -d. -f1)
if [ "$NODE_MAJOR" -lt 20 ]; then
    echo "❌ Error: Node.js version $NODE_VERSION is not supported."
    echo "   Agent-insight requires Node.js 20 or higher."
    echo "   Please upgrade your Node.js version: https://nodejs.org/"
    exit 1
fi
echo "✅ Node.js version: $NODE_VERSION"

# 1. Setup Directories
mkdir -p "$AGENT_INSIGHT_HOME"
mkdir -p "$AGENT_INSIGHT_HOME/logs"
mkdir -p "$HOME/.opencode/skills"
mkdir -p "$HOME/.claude/projects"
mkdir -p "$HOME/.openclaw/agents"
mkdir -p ".opencode/skills"
echo "📂 Created necessary directories"

# 2. Framework selection
FRAMEWORKS_PRESELECTED="${frameworksPreselected ? 'true' : 'false'}"
SELECTED_FRAMEWORKS="${bashDoubleQuoted(selectedFrameworks)}"
if [ "$FRAMEWORKS_PRESELECTED" = "true" ]; then
    echo "✅ 将安装预选组件: $SELECTED_FRAMEWORKS"
else
# 2b. Interactive Framework Selection with inquirer
echo ""

SELECTOR_SCRIPT="$AGENT_INSIGHT_HOME/framework_selector.mjs"
SELECTOR_RESULT="$AGENT_INSIGHT_HOME/.selector_result"

# Install inquirer and tsx if not already installed
cd "$AGENT_INSIGHT_HOME"
if [ ! -d "node_modules/inquirer" ] || [ ! -d "node_modules/tsx" ]; then
    echo "📦 Installing dependencies for interactive selection..."
    npm install inquirer tsx --save 2>/dev/null
fi

cat > "$SELECTOR_SCRIPT" << 'SELECTOR_EOF'
import inquirer from 'inquirer';
import fs from 'fs';

const frameworks = [
    { name: 'OpenCode', value: 'opencode' },
    { name: 'Claude Code', value: 'claude' },
    { name: 'CodeAgent', value: 'codeagent' },
    { name: 'Hermes', value: 'hermes' },
    { name: 'OpenClaw', value: 'openclaw' },
    { name: 'xiaoO', value: 'xiaoo' },
    { name: 'JiuwenSwarm', value: 'jiuwen' },
    { name: 'LlamaIndex', value: 'llamaindex' },
    { name: 'Qoder CN product family', value: 'qoder' },
    { name: 'Trae IDE', value: 'trae' },
    { name: 'AcTrail', value: 'actrail' },
    { name: 'Pi Agent', value: 'pi-agent' },
    { name: 'Codex', value: 'codex' },
    { name: 'Qwen Code', value: 'qwencode' },
    { name: 'DeepSeek Harness', value: 'deepseek-harness' },
    { name: 'QwenPaw', value: 'qwenpaw' },
    { name: 'MCTS (xGovernor)', value: 'mcts-xgovernor' },
    { name: 'WorkBuddy', value: 'workbuddy' },
    { name: 'Dify', value: 'dify' }
];

async function select() {
    console.log('');
    console.log('\\x1b[36m%s\\x1b[0m', '╔══════════════════════════════════════════════════════════╗');
    console.log('\\x1b[36m%s\\x1b[0m', '║                                                          ║');
    console.log('\\x1b[1m\\x1b[36m%s\\x1b[0m', '║                 ✨ Agent-insight ✨                      ║');
    console.log('\\x1b[36m%s\\x1b[0m', '║                                                          ║');
    console.log('\\x1b[36m%s\\x1b[0m', '╚══════════════════════════════════════════════════════════╝');
    console.log('');
    console.log('\\x1b[90m%s\\x1b[0m', '  提示: ↑↓ 移动  |  空格 选择  |  a 全选  |  i 反选  |  Enter 确认');
    console.log('');

    const answers = await inquirer.prompt([
        {
            type: 'checkbox',
            name: 'frameworks',
            message: '集成到：',
            choices: frameworks,
            pageSize: 10,
            loop: false
        }
    ]);

    const selected = answers.frameworks;
    
    if (selected.length > 0) {
        console.log('');
        console.log('\\x1b[32m%s\\x1b[0m', '✅ 将安装以下组件:');
        selected.forEach(fw => {
            const name = frameworks.find(f => f.value === fw)?.name || fw;
            console.log('\\x1b[32m%s\\x1b[0m', '   • ' + name);
        });
        console.log('');
    } else {
        console.log('');
        console.log('\\x1b[33m%s\\x1b[0m', '⚠️  未选择任何组件，将不进行安装。');
        console.log('');
    }

    // Write result to file for bash to read
    const resultFile = process.env.SELECTOR_RESULT_FILE || process.env.HOME + '/.agent-insight/.selector_result';
    fs.writeFileSync(resultFile, selected.join(','));
}

select().catch(err => {
    console.error('Error:', err);
    process.exit(1);
});
SELECTOR_EOF

# Run the selector interactively from /dev/tty
# Export the result file path so the selector knows where to write
export SELECTOR_RESULT_FILE="$SELECTOR_RESULT"
cd "$AGENT_INSIGHT_HOME" && ./node_modules/.bin/tsx "$SELECTOR_SCRIPT" < /dev/tty

# Read the selection result from file
if [ -f "$SELECTOR_RESULT" ]; then
    SELECTED_FRAMEWORKS=$(cat "$SELECTOR_RESULT")
    rm -f "$SELECTOR_RESULT"
else
    SELECTED_FRAMEWORKS=""
fi
fi

# Legacy Goal Plus selection is now a Pi installation alias.
if [[ ",$SELECTED_FRAMEWORKS," == *",goal-plus,"* ]]; then
    SELECTED_FRAMEWORKS=$(printf "%s" "$SELECTED_FRAMEWORKS" | awk -F, '{ out=""; for (i=1;i<=NF;i++) { value=($i=="goal-plus" ? "pi-agent" : $i); if (value!="" && "," out "," !~ "," value ",") out=(out=="" ? value : out "," value) } print out }')
fi

# Set installation flags based on selection
INSTALL_DIFY=false
if [[ ",$SELECTED_FRAMEWORKS," == *",dify,"* ]]; then INSTALL_DIFY=true; fi
INSTALL_OPENCODE=false
INSTALL_CLAUDE=false
INSTALL_CODEAGENT=false
INSTALL_HERMES=false
INSTALL_OPENCLAW=false
INSTALL_XIAOO=false
INSTALL_JIUWEN=false
INSTALL_LLAMAINDEX=false
LLAMAINDEX_READY=false
INSTALL_QODER=false
INSTALL_TRAE=false
INSTALL_ACTRAIL=false
INSTALL_ACTRAIL=false
INSTALL_CODEX=false
INSTALL_QWENCODE=false
INSTALL_DEEPSEEK_HARNESS=false
INSTALL_QWENPAW=false
INSTALL_MCTS_XGOVERNOR=false
DEEPSEEK_HARNESS_SETUP_OK=false
MCTS_XGOVERNOR_SETUP_OK=false
CODEX_SETUP_OK=false
PI_AGENT_SETUP_OK=false
GOAL_PLUS_SETUP_OK=false
GOAL_PLUS_SOURCE_OK=false

if [[ "$SELECTED_FRAMEWORKS" == *"opencode"* ]]; then
    INSTALL_OPENCODE=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"claude"* ]]; then
    INSTALL_CLAUDE=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"codeagent"* ]]; then
    INSTALL_CODEAGENT=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"hermes"* ]]; then
    INSTALL_HERMES=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"openclaw"* ]]; then
    INSTALL_OPENCLAW=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"xiaoo"* ]]; then
    INSTALL_XIAOO=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"jiuwen"* ]]; then
    INSTALL_JIUWEN=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"llamaindex"* ]]; then
    INSTALL_LLAMAINDEX=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"qoder"* ]]; then
    INSTALL_QODER=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"trae"* ]]; then
    INSTALL_TRAE=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"actrail"* ]]; then
    INSTALL_ACTRAIL=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"codex"* ]]; then
    INSTALL_CODEX=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"qwencode"* ]]; then
    INSTALL_QWENCODE=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"deepseek-harness"* ]]; then
    INSTALL_DEEPSEEK_HARNESS=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"qwenpaw"* ]]; then
    INSTALL_QWENPAW=true
fi
if [[ ",$SELECTED_FRAMEWORKS," == *",mcts-xgovernor,"* ]]; then
    INSTALL_MCTS_XGOVERNOR=true
fi
if [[ "$SELECTED_FRAMEWORKS" == *"workbuddy"* ]]; then
    echo "ℹ️  WorkBuddy 是 Windows 桌面应用，采集器仅支持 Windows。请在 Windows 上运行 npx agent-insight install 接入 WorkBuddy。"
fi

# Exit if nothing selected
if [ "$INSTALL_DIFY" = "false" ] && [ "$INSTALL_OPENCODE" = "false" ] && [ "$INSTALL_CLAUDE" = "false" ] && [ "$INSTALL_CODEAGENT" = "false" ] && [ "$INSTALL_HERMES" = "false" ] && [ "$INSTALL_OPENCLAW" = "false" ] && [ "$INSTALL_XIAOO" = "false" ] && [ "$INSTALL_JIUWEN" = "false" ] && [ "$INSTALL_LLAMAINDEX" = "false" ] && [ "$INSTALL_QODER" = "false" ] && [ "$INSTALL_TRAE" = "false" ] && [ "$INSTALL_ACTRAIL" = "false" ] && [ "$INSTALL_CODEX" = "false" ] && [ "$INSTALL_QWENCODE" = "false" ] && [ "$INSTALL_DEEPSEEK_HARNESS" = "false" ] && [ "$INSTALL_QWENPAW" = "false" ] && [ "$INSTALL_MCTS_XGOVERNOR" = "false" ]; then
    echo "⚠️  未选择任何框架组件，将跳过插件安装。"
    echo "   继续执行配置步骤..."
    echo ""
fi

# 3. Download Components
if [ "$INSTALL_OPENCODE" = "true" ]; then
    OPENCODE_CONFIG_DIR="\${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
    mkdir -p "$OPENCODE_CONFIG_DIR/plugins"
    echo "⏬ Downloading OpenCode Plugin..."
    rm -f "$OPENCODE_CONFIG_DIR/plugins/Skill-Insight.ts" "$OPENCODE_CONFIG_DIR/plugins/Witty-Skill-Insight.ts" 2>/dev/null || true
    rm -f "$HOME/.opencode/plugins/Skill-Insight.ts" "$HOME/.opencode/plugins/Witty-Skill-Insight.ts" 2>/dev/null || true
    OPENCODE_PLUGIN_QUERY=""
    OPENCODE_INSTALLED_VERSION=$(opencode --version 2>/dev/null || true)
    if printf "%s\\n" "$OPENCODE_INSTALLED_VERSION" | grep -Eq '^[[:space:]]*(opencode[[:space:]]+)?v?2[.]'; then OPENCODE_PLUGIN_QUERY="?apiVersion=2"; fi
    if [ -n "$OPENCODE_PLUGIN_QUERY" ] && { [ -f "$OPENCODE_CONFIG_DIR/plugins/agent-insight-ras.js" ] || grep -Fq "agent-insight-ras" "$OPENCODE_CONFIG_DIR/opencode.json" "$OPENCODE_CONFIG_DIR/opencode.jsonc" 2>/dev/null; }; then
        echo "⚠️  检测到旧 agent-insight-ras，OpenCode 2.x 不兼容。请先备份 $OPENCODE_CONFIG_DIR，再移走 plugins/agent-insight-ras.js 并移除配置中对应的 plugin 条目；保留其他插件、模型和自定义 Agent 配置。"
    fi
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/opencode$OPENCODE_PLUGIN_QUERY" -o "$OPENCODE_CONFIG_DIR/plugins/Witty-Skill-Insight.ts"
    echo "⏬ Downloading OpenCode Uploader..."
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/opencode-uploader" -o "$AGENT_INSIGHT_HOME/opencode_uploader_client.js"
    echo "⏬ Installing OpenCode commands..."
    mkdir -p "$OPENCODE_CONFIG_DIR/commands"
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/opencode-commands/si-optimizer" -o "$OPENCODE_CONFIG_DIR/commands/si-optimizer.md"
    if [ -z "$OPENCODE_PLUGIN_QUERY" ]; then
    echo "⏬ Downloading OpenCode TUI Plugin..."
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/opencode-tui" -o "$OPENCODE_CONFIG_DIR/plugins/Witty-Skill-Insight.tui.tsx"
    export TUI_PLUGIN_PATH="$OPENCODE_CONFIG_DIR/plugins/Witty-Skill-Insight.tui.tsx"
    export TUI_CONFIG_FILE="$OPENCODE_CONFIG_DIR/tui.json"
    if command -v node &> /dev/null; then
      node - <<'NODE'
const fs = require("fs");
const path = require("path");
const file = process.env.TUI_CONFIG_FILE;
const pluginPath = process.env.TUI_PLUGIN_PATH;
let data = {};
try {
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8");
    data = text && text.trim() ? JSON.parse(text) : {};
  }
} catch {}
if (!data || typeof data !== "object") data = {};
const list = Array.isArray(data.plugin) ? data.plugin.slice() : [];
if (pluginPath && !list.includes(pluginPath)) list.push(pluginPath);
data.plugin = list;
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(data, null, 2));
NODE
    else
      echo "⚠️  node not found; skip TUI plugin config patch."
    fi
    fi
fi

if [ "$INSTALL_CLAUDE" = "true" ]; then
    echo "🛰️  Claude Code will use official OpenTelemetry logs; no session-file watcher is required."
fi

if [ "$INSTALL_HERMES" = "true" ]; then
    echo "Installing Agent Insight Hermes plugin..."
    HERMES_HOME="\${HERMES_HOME:-$HOME/.hermes}"
    HERMES_PLUGIN_DIR="$HERMES_HOME/plugins/agent_insight_hermes"
    mkdir -p "$HERMES_PLUGIN_DIR"
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/hermes-plugin" -o "$HERMES_PLUGIN_DIR/__init__.py"
    cat > "$HERMES_PLUGIN_DIR/plugin.yaml" <<'HERMES_PLUGIN_EOF'
name: agent_insight_hermes
version: 0.2.0
description: Agent Insight telemetry for Hermes
provides_hooks:
  - pre_llm_call
  - post_llm_call
  - pre_api_request
  - post_api_request
  - api_request_error
  - pre_tool_call
  - post_tool_call
  - subagent_start
  - subagent_stop
  - on_session_end
HERMES_PLUGIN_EOF
    if command -v hermes >/dev/null 2>&1; then
        hermes plugins enable agent_insight_hermes --no-allow-tool-override || echo "Warning: enable the plugin manually with: hermes plugins enable agent_insight_hermes --no-allow-tool-override"
    else
        echo "Warning: hermes command not found. The plugin files were installed; enable agent_insight_hermes after installing Hermes."
    fi
fi

if [ "$INSTALL_OPENCLAW" = "true" ]; then
    echo "⏬ Downloading OpenClaw Watcher..."
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/openclaw-watcher" -o "$AGENT_INSIGHT_HOME/openclaw_watcher_client.ts"
fi

if [ "$INSTALL_JIUWEN" = "true" ]; then
    echo "⏬ Installing Agent-insight JiuwenSwarm extension..."
    JW_HOME="\${JIUWENSWARM_DATA_DIR:-$HOME/.jiuwenswarm}"
    JW_EXT_DIR="$JW_HOME/extensions/agent-insight-observability"
    mkdir -p "$JW_EXT_DIR" "$JW_HOME/config"
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/jiuwen-extension" -o "$JW_EXT_DIR/extension.py"
    cat > "$JW_EXT_DIR/extension.yaml" <<'JIUWEN_EXT_EOF'
id: agent-insight-observability
name: agent-insight-observability
version: 0.1.0
description: Zero-code observability onboarding for JiuwenSwarm via agent-core OTLP.
author: agent-insight
min_jiuwenswarm_version: "0.2.0"
dependencies: {}
config_schema:
  type: object
JIUWEN_EXT_EOF
    echo "✅ JiuwenSwarm extension installed at $JW_EXT_DIR"
fi

if [ "$INSTALL_LLAMAINDEX" = "true" ]; then
    LLAMAINDEX_CONFIGURED_VENV="${bashDoubleQuoted(llamaIndexVenv)}"
    LLAMAINDEX_CONFIGURED_MODE="${bashDoubleQuoted(llamaIndexPythonMode)}"
    LLAMAINDEX_VENV=""
    LLAMAINDEX_PYTHON=""
    if [ "$LLAMAINDEX_CONFIGURED_MODE" = "venv" ]; then
        LLAMAINDEX_VENV="$LLAMAINDEX_CONFIGURED_VENV"
    elif [ "$LLAMAINDEX_CONFIGURED_MODE" = "global" ]; then
        LLAMAINDEX_PYTHON_MODE="global PATH"
    else
        LLAMAINDEX_PYTHON="\${AGENT_INSIGHT_LLAMAINDEX_PYTHON:-}"
        if [ -z "$LLAMAINDEX_PYTHON" ]; then LLAMAINDEX_VENV="\${AGENT_INSIGHT_LLAMAINDEX_VENV:-$LLAMAINDEX_CONFIGURED_VENV}"; fi
    fi
    case "$LLAMAINDEX_VENV" in
        "~") LLAMAINDEX_VENV="$HOME" ;;
        "~/"*) LLAMAINDEX_VENV="$HOME/\${LLAMAINDEX_VENV#\~/}" ;;
    esac
    LLAMAINDEX_PYTHON_MODE="\${LLAMAINDEX_PYTHON_MODE:-explicit interpreter}"
    if [ -z "$LLAMAINDEX_PYTHON" ] && [ -n "$LLAMAINDEX_VENV" ]; then
        LLAMAINDEX_PYTHON_MODE="virtual environment"
        if [ -x "$LLAMAINDEX_VENV/bin/python" ]; then LLAMAINDEX_PYTHON="$LLAMAINDEX_VENV/bin/python"; elif [ -x "$LLAMAINDEX_VENV/Scripts/python.exe" ]; then LLAMAINDEX_PYTHON="$LLAMAINDEX_VENV/Scripts/python.exe"; fi
    elif [ -z "$LLAMAINDEX_PYTHON" ]; then
        LLAMAINDEX_PYTHON_MODE="global PATH"
        if command -v python3 >/dev/null 2>&1; then LLAMAINDEX_PYTHON=$(command -v python3); elif command -v python >/dev/null 2>&1; then LLAMAINDEX_PYTHON=$(command -v python); fi
    fi
    if [ -z "$LLAMAINDEX_PYTHON" ]; then
        if [ -n "$LLAMAINDEX_VENV" ]; then echo "❌ No Python interpreter found in virtual environment: $LLAMAINDEX_VENV"; else echo "❌ Python 3.10+ is required for the LlamaIndex collector."; fi
    elif ! "$LLAMAINDEX_PYTHON" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"; then
        echo "❌ $LLAMAINDEX_PYTHON must be Python 3.10 or newer."
    else
        echo "🐍 LlamaIndex Python ($LLAMAINDEX_PYTHON_MODE): $LLAMAINDEX_PYTHON"
        if ! "$LLAMAINDEX_PYTHON" -c "import llama_index.core" >/dev/null 2>&1; then
            echo "ℹ️  LlamaIndex is not installed in $LLAMAINDEX_PYTHON; deployment will continue. Activate the observed project environment before running the Agent."
        fi
        if ! "$LLAMAINDEX_PYTHON" -m pip install --disable-pip-version-check "llama-index-observability-otel==0.6.4"; then
            echo "❌ Unable to install llama-index-observability-otel 0.6.4 in $LLAMAINDEX_PYTHON."
        else
        LLAMAINDEX_ARCHIVE=$(mktemp "\${TMPDIR:-/tmp}/agent-insight-llamaindex.XXXXXX.zip")
        LLAMAINDEX_PACKAGE_URL="$AGENT_INSIGHT_BASE_URL/api/ingest/setup/llamaindex-collector"
        LLAMAINDEX_ROOT="$AGENT_INSIGHT_HOME/collectors/llamaindex"
        LLAMAINDEX_SOURCE_DIR="$LLAMAINDEX_ROOT/current"
        LLAMAINDEX_STAGING="$LLAMAINDEX_ROOT/.install-$$"
        LLAMAINDEX_BACKUP="$LLAMAINDEX_ROOT/.previous-$$"
        mkdir -p "$LLAMAINDEX_ROOT"
        rm -rf "$LLAMAINDEX_STAGING" "$LLAMAINDEX_BACKUP"
        mkdir -p "$LLAMAINDEX_STAGING"
        if curl -sSf "$LLAMAINDEX_PACKAGE_URL" -o "$LLAMAINDEX_ARCHIVE" && "$LLAMAINDEX_PYTHON" -m zipfile -e "$LLAMAINDEX_ARCHIVE" "$LLAMAINDEX_STAGING" && [ -f "$LLAMAINDEX_STAGING/agent_insight_llamaindex/__init__.py" ]; then
            [ ! -d "$LLAMAINDEX_SOURCE_DIR" ] || mv "$LLAMAINDEX_SOURCE_DIR" "$LLAMAINDEX_BACKUP"
            if mv "$LLAMAINDEX_STAGING" "$LLAMAINDEX_SOURCE_DIR"; then
                rm -rf "$LLAMAINDEX_BACKUP"
                LLAMAINDEX_READY=true
                echo "✅ LlamaIndex Trace Collector deployed at $LLAMAINDEX_SOURCE_DIR"
            else
                [ ! -d "$LLAMAINDEX_BACKUP" ] || mv "$LLAMAINDEX_BACKUP" "$LLAMAINDEX_SOURCE_DIR"
                echo "❌ Unable to activate the downloaded LlamaIndex collector."
            fi
        else
            echo "❌ Unable to download or extract the LlamaIndex collector."
        fi
        rm -f "$LLAMAINDEX_ARCHIVE"
        rm -rf "$LLAMAINDEX_STAGING" "$LLAMAINDEX_BACKUP"
        if [ "$LLAMAINDEX_READY" = "true" ]; then
            agent_insight_write_script > "$AGENT_INSIGHT_HOME/llamaindex_env.sh" << 'LLAMAINDEX_ENV_EOF'
# Agent Insight LlamaIndex collector path (direct deployment)
LLAMAINDEX_COLLECTOR_DIR="$AGENT_INSIGHT_HOME/collectors/llamaindex/current"
case ":\${PYTHONPATH:-}:" in
  *":$LLAMAINDEX_COLLECTOR_DIR:"*) ;;
  *) export PYTHONPATH="$LLAMAINDEX_COLLECTOR_DIR\${PYTHONPATH:+:$PYTHONPATH}" ;;
esac
LLAMAINDEX_ENV_EOF
            printf 'export AGENT_INSIGHT_LLAMAINDEX_PYTHON=%q\n' "$LLAMAINDEX_PYTHON" >> "$AGENT_INSIGHT_HOME/llamaindex_env.sh"
            if [ -n "$LLAMAINDEX_VENV" ]; then printf 'export AGENT_INSIGHT_LLAMAINDEX_VENV=%q\n' "$LLAMAINDEX_VENV" >> "$AGENT_INSIGHT_HOME/llamaindex_env.sh"; fi
            if [ -z "$LLAMAINDEX_VENV" ]; then echo 'unset AGENT_INSIGHT_LLAMAINDEX_VENV' >> "$AGENT_INSIGHT_HOME/llamaindex_env.sh"; fi
            . "$AGENT_INSIGHT_HOME/llamaindex_env.sh"
            case "\${SHELL:-}" in */zsh) SHELL_RC="$HOME/.zshrc" ;; *) SHELL_RC="$HOME/.bashrc" ;; esac
            touch "$SHELL_RC"
            if ! grep -Fq "$AGENT_INSIGHT_HOME/llamaindex_env.sh" "$SHELL_RC"; then
                echo "source \"$AGENT_INSIGHT_HOME/llamaindex_env.sh\"" >> "$SHELL_RC"
            fi
            agent_insight_write_script > "$AGENT_INSIGHT_HOME/uninstall_llamaindex_collector.sh" << 'LLAMAINDEX_UNINSTALL_EOF'
#!/bin/bash
set -e
if [ "\${1:-}" = "--purge" ]; then
  rm -rf "$AGENT_INSIGHT_HOME/otel_data/llamaindex"
  rm -f "$AGENT_INSIGHT_HOME/llamaindex.json" "$AGENT_INSIGHT_HOME/llamaindex.env"
fi
rm -rf "$AGENT_INSIGHT_HOME/collectors/llamaindex"
rm -f "$AGENT_INSIGHT_HOME/llamaindex_env.sh"
for SHELL_RC in "$HOME/.bashrc" "$HOME/.zshrc"; do
  if [ -f "$SHELL_RC" ]; then
    CLEANED_RC="\${SHELL_RC}.agent-insight-llamaindex.$$"
    grep -Fv "$AGENT_INSIGHT_HOME/llamaindex_env.sh" "$SHELL_RC" > "$CLEANED_RC" || true
    mv "$CLEANED_RC" "$SHELL_RC"
  fi
done
rm -f "$AGENT_INSIGHT_HOME/uninstall_llamaindex_collector.sh"
echo "LlamaIndex collector removed. Restart running Python processes to unload existing handlers."
LLAMAINDEX_UNINSTALL_EOF
            chmod +x "$AGENT_INSIGHT_HOME/uninstall_llamaindex_collector.sh"
        fi
        fi
    fi
fi

if [ "$INSTALL_QODER" = "true" ]; then
    echo "Downloading Agent Insight Qoder CN collectors..."
    QODER_DIST_DIR="$AGENT_INSIGHT_HOME/qoder-distribution"
    mkdir -p "$QODER_DIST_DIR"
    for component in qoder_setup.mjs qoder_token_usage_env.mjs qoder_trace_collector.mjs qoder_uploader_client.mjs qoder_work_setup.mjs; do
        curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup?component=$component" -o "$QODER_DIST_DIR/$component"
    done
fi
if [ "$INSTALL_TRAE" = "true" ]; then
    echo "Installing Trae IDE collector..."
    echo "  Step 1: Downloading VSIX..."
    TMP_VSIX="/tmp/trae-collector.vsix"
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/trae" -o "$TMP_VSIX"

    INSTALLED=false
    # Try TRAE CLI first (handles extension registration automatically)
    if command -v trae-cn &>/dev/null; then
        echo "  Step 2: Installing via trae-cn CLI..."
        trae-cn --install-extension "$TMP_VSIX" --force 2>/dev/null && INSTALLED=true
    fi
    if ! $INSTALLED && command -v trae &>/dev/null; then
        echo "  Step 2: Installing via trae CLI..."
        trae --install-extension "$TMP_VSIX" --force 2>/dev/null && INSTALLED=true
    fi

    # Fallback: deploy directly to filesystem
    if ! $INSTALLED; then
        echo "  Step 2: No IDE CLI found, deploying to filesystem..."
        # Detect TRAE install directory (trae-cn or trae-cn-server)
        TRAE_ROOT=""
        for d in "$HOME/.trae-cn" "$HOME/.trae-cn-server"; do
            if [ -d "$d" ]; then TRAE_ROOT="$d"; break; fi
        done
        if [ -z "$TRAE_ROOT" ]; then
            TRAE_ROOT="$HOME/.trae-cn-server"
            echo "  (TRAE not found, using default: $TRAE_ROOT)"
        else
            echo "  Found TRAE at: $TRAE_ROOT"
        fi

        EXT_DIR="$TRAE_ROOT/extensions"
        EXT_NAME="agent-insight.agent-insight-trae-collector-0.1.0"
        TARGET="$EXT_DIR/$EXT_NAME"

        # Step 3: Extract VSIX to extensions directory
        echo "  Step 3: Extracting VSIX to $TARGET..."
        mkdir -p "$TARGET"
        unzip -o "$TMP_VSIX" -d "$TARGET" 2>/dev/null
        if [ -d "$TARGET/extension" ]; then
            cp -r "$TARGET/extension/"* "$TARGET/" 2>/dev/null
            rm -rf "$TARGET/extension" "$TARGET/extension.vsixmanifest" "$TARGET/[Content_Types].xml" 2>/dev/null
        fi

        # Step 4: Register in extensions.json (remove old + add new)
        echo "  Step 4: Registering extension..."
        EXT_JSON="$EXT_DIR/extensions.json"
        if [ -f "$EXT_JSON" ]; then
            export _EXT_JSON="$EXT_JSON" _TARGET="$TARGET" _EXT_NAME="$EXT_NAME"
            python3 << 'TRAE_PYEOF'
import json, time, os
ext_id = "agent-insight.agent-insight-trae-collector"
ext_json = os.environ["_EXT_JSON"]
target = os.environ["_TARGET"]
ext_name = os.environ["_EXT_NAME"]
with open(ext_json) as f:
    exts = json.load(f)
exts = [e for e in exts if e.get("identifier",{}).get("id","") != ext_id]
exts.append({
    "identifier": {"id": ext_id},
    "version": "0.1.0",
    "location": {"$mid": 1, "fsPath": target, "path": target, "scheme": "file"},
    "relativeLocation": ext_name,
    "metadata": {"installedTimestamp": int(time.time() * 1000), "pinned": True, "source": "vsix"}
})
with open(ext_json, "w") as f:
    json.dump(exts, f, indent=2)
TRAE_PYEOF
            echo "  [OK] Extension registered"
        else
            echo "  [WARN] extensions.json not found, extension registration skipped"
        fi
        INSTALLED=true
    fi

    # Clean stale cached copies in Trae IDE bin/ to prevent version mismatch
    for TRAE_SERVER in "$HOME/.trae-cn-server" "$HOME/.trae-cn"; do
        if [ -d "$TRAE_SERVER/bin" ]; then
            find "$TRAE_SERVER/bin" -maxdepth 3 -type d -name "agent-insight*" -exec rm -rf {} + 2>/dev/null
        fi
    done

    rm -f "$TMP_VSIX"

    # Step 5: Deploy Hook scripts (via extension setup.sh)
    EXT_NAME="agent-insight.agent-insight-trae-collector-0.1.0"
    for TRAE_BASE in "$HOME/.trae-cn" "$HOME/.trae-cn-server"; do
        SETUP_SCRIPT="$TRAE_BASE/extensions/$EXT_NAME/setup.sh"
        if [ -f "$SETUP_SCRIPT" ]; then
            echo "  Step 5: Deploying Hook scripts..."
            bash "$SETUP_SCRIPT"
            break
        fi
    done

    echo "  [OK] Trae IDE collector installed"
    echo "  [NOTE] Restart TRAE IDE to activate"
fi

if [ "$INSTALL_QWENCODE" = "true" ]; then
    echo "⏬ Installing Qwen Code Trace Collector from local npm package..."
    QWENCODE_PACKAGE_ROOT=$(node -p "require('path').dirname(require.resolve('agent-insight/package.json'))")
    node "$QWENCODE_PACKAGE_ROOT/scripts/qwencode-collector/install.mjs"
fi

# 4. Configure ~/.agent-insight/.env (Auto mode - no interaction)
AGENT_INSIGHT_CONFIG_FILE="$AGENT_INSIGHT_HOME/.env"
FINAL_SHOW_TASK_STATS="true"
if [ -f "$AGENT_INSIGHT_CONFIG_FILE" ]; then
  EXISTING_SHOW_TASK_STATS=$(grep '^AGENT_INSIGHT_SHOW_TASK_STATS=' "$AGENT_INSIGHT_CONFIG_FILE" | head -n 1 | cut -d'=' -f2-)
  if [ -n "$EXISTING_SHOW_TASK_STATS" ]; then
    FINAL_SHOW_TASK_STATS="$EXISTING_SHOW_TASK_STATS"
  fi
fi

# Per-account isolation: namespace opencode spool/checkpoint by API-key hash so
# switching accounts on one machine doesn't replay another account's history.
EXISTING_KEY=""
EXISTING_UPLOAD_SINCE_MS=""
if [ -f "$AGENT_INSIGHT_CONFIG_FILE" ]; then
  EXISTING_KEY=$(grep '^AGENT_INSIGHT_API_KEY=' "$AGENT_INSIGHT_CONFIG_FILE" | head -n 1 | cut -d'=' -f2-)
  EXISTING_UPLOAD_SINCE_MS=$(grep '^AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=' "$AGENT_INSIGHT_CONFIG_FILE" | head -n 1 | cut -d'=' -f2-)
fi
CLIENT_KEY_HASH=$(printf '%s' "$AGENT_INSIGHT_API_KEY" | { shasum -a 256 2>/dev/null || sha256sum; } | cut -c1-16)
NOW_MS=$(node -e 'process.stdout.write(String(Date.now()))' 2>/dev/null || echo $(( $(date +%s) * 1000 )))
if [ -n "$EXISTING_UPLOAD_SINCE_MS" ] && [ "$AGENT_INSIGHT_API_KEY" = "$EXISTING_KEY" ]; then
  UPLOAD_SINCE_MS="$EXISTING_UPLOAD_SINCE_MS"
else
  UPLOAD_SINCE_MS="$NOW_MS"
fi

echo "⚙️  Updating configuration..."
touch "$AGENT_INSIGHT_CONFIG_FILE"
if [ -f "$AGENT_INSIGHT_CONFIG_FILE" ]; then
    cp "$AGENT_INSIGHT_CONFIG_FILE" "\${AGENT_INSIGHT_CONFIG_FILE}.bak"
    grep -v "^AGENT_INSIGHT_HOST=" "\${AGENT_INSIGHT_CONFIG_FILE}.bak" | grep -v "^AGENT_INSIGHT_API_KEY=" | grep -v "^AGENT_INSIGHT_SHOW_TASK_STATS=" | grep -v "^AGENT_INSIGHT_RETENTION_DAYS=" | grep -v "^AGENT_INSIGHT_OPENCODE_OTEL_ENABLE=" | grep -v "^AGENT_INSIGHT_OPENCODE_SPOOL_DIR=" | grep -v "^AGENT_INSIGHT_OPENCODE_UPLOADER=" | grep -v "^AGENT_INSIGHT_CLAUDE_OTEL_SPOOL_DIR=" | grep -v "^AGENT_INSIGHT_CODEAGENT_OTEL_SPOOL_DIR=" | grep -v "^AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES=" | grep -v "^AGENT_INSIGHT_MAX_TOOL_IO=" | grep -v "^AGENT_INSIGHT_MAX_EVENT_STRING=" | grep -v "^AGENT_INSIGHT_OPENCODE_UPLOAD_COOLDOWN_MS=" | grep -v "^AGENT_INSIGHT_CLIENT_KEY_HASH=" | grep -v "^AGENT_INSIGHT_OPENCODE_CHECKPOINT=" | grep -v "^AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=" > "$AGENT_INSIGHT_CONFIG_FILE"
    rm "\${AGENT_INSIGHT_CONFIG_FILE}.bak"
fi
echo "AGENT_INSIGHT_HOST=$AGENT_INSIGHT_HOST" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_API_KEY=$AGENT_INSIGHT_API_KEY" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_SHOW_TASK_STATS=$FINAL_SHOW_TASK_STATS" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_RETENTION_DAYS=10" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_OTEL_ENABLE=true" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_CLIENT_KEY_HASH=$CLIENT_KEY_HASH" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_SPOOL_DIR=$AGENT_INSIGHT_HOME/otel_data/opencode/$CLIENT_KEY_HASH" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_CHECKPOINT=$AGENT_INSIGHT_HOME/opencode_uploader_checkpoint_$CLIENT_KEY_HASH.json" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=$UPLOAD_SINCE_MS" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_UPLOADER=$AGENT_INSIGHT_HOME/opencode_uploader_client.js" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_CLAUDE_OTEL_SPOOL_DIR=$AGENT_INSIGHT_HOME/otel_data/claude" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES=file:$AGENT_INSIGHT_HOME/claude_raw_bodies" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_CODEAGENT_OTEL_SPOOL_DIR=$AGENT_INSIGHT_HOME/otel_data/codeagent" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_MAX_TOOL_IO=4000" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_MAX_EVENT_STRING=20000" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "AGENT_INSIGHT_OPENCODE_UPLOAD_COOLDOWN_MS=15000" >> "$AGENT_INSIGHT_CONFIG_FILE"
echo "✅ Configuration updated at $AGENT_INSIGHT_CONFIG_FILE"
echo "   AGENT_INSIGHT_HOST=$AGENT_INSIGHT_HOST"
echo "   AGENT_INSIGHT_API_KEY=********"

if [ "$INSTALL_DIFY" = "true" ]; then agent_insight_setup_dify "${bashDoubleQuoted(baseUrl)}" "$AGENT_INSIGHT_API_KEY" || exit 1; fi

if [ "$INSTALL_DEEPSEEK_HARNESS" = "true" ]; then
    if [ -z "$AGENT_INSIGHT_API_KEY" ]; then
        echo "Warning: DeepSeek Harness observability requires an API key; configure one and rerun setup."
    else
        echo "⏬ Installing DeepSeek Harness observability..."
        DEEPSEEK_HARNESS_INSTALLER="$(mktemp)"
        if curl -fsSL "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/deepseek-harness" -o "$DEEPSEEK_HARNESS_INSTALLER" && AGENT_INSIGHT_BASE_URL="$AGENT_INSIGHT_BASE_URL" AGENT_INSIGHT_API_KEY="$AGENT_INSIGHT_API_KEY" sh "$DEEPSEEK_HARNESS_INSTALLER"; then
            DEEPSEEK_HARNESS_SETUP_OK=true
        else
            echo "Warning: DeepSeek Harness observability installation did not complete; review the errors above."
        fi
        rm -f "$DEEPSEEK_HARNESS_INSTALLER"
    fi
fi

if [ "$INSTALL_CODEX" = "true" ]; then
    echo "⏬ Installing Codex collector..."
    export AGENT_INSIGHT_API_KEY
    export AGENT_INSIGHT_BASE_URL
    CODEX_INSTALLER="$(mktemp)"
    curl -fsSL "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/codex" -o "$CODEX_INSTALLER"
    if ! sh "$CODEX_INSTALLER"; then rm -f "$CODEX_INSTALLER"; exit 1; fi
    CODEX_SETUP_OK=true
    rm -f "$CODEX_INSTALLER"
fi

if [ "$INSTALL_QWENPAW" = "true" ]; then
    echo "⏬ Installing QwenPaw AgentInsight collector..."
    if command -v python3 >/dev/null 2>&1; then QWENPAW_PYTHON="$(command -v python3)"; elif command -v python >/dev/null 2>&1; then QWENPAW_PYTHON="$(command -v python)"; else echo "❌ Python 3.11+ is required for the QwenPaw collector."; exit 1; fi
    if ! "$QWENPAW_PYTHON" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)"; then echo "❌ $QWENPAW_PYTHON must be Python 3.11 or newer."; exit 1; fi
    QWENPAW_ROOT="$AGENT_INSIGHT_HOME/collectors/qwenpaw"
    QWENPAW_ARCHIVE="$QWENPAW_ROOT/agent-insight-qwenpaw.zip"
    QWENPAW_SOURCE_DIR="$QWENPAW_ROOT/current"
    rm -rf "$QWENPAW_SOURCE_DIR"
    mkdir -p "$QWENPAW_ROOT" "$QWENPAW_SOURCE_DIR"
    curl -sSf "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qwenpaw-collector" -o "$QWENPAW_ARCHIVE"
    "$QWENPAW_PYTHON" -m zipfile -e "$QWENPAW_ARCHIVE" "$QWENPAW_SOURCE_DIR"
    "$QWENPAW_PYTHON" -m pip install --disable-pip-version-check --upgrade "$QWENPAW_SOURCE_DIR"
    "$QWENPAW_PYTHON" -m qwenpaw_insight.cli install --host "$AGENT_INSIGHT_HOST" --api-key "$AGENT_INSIGHT_API_KEY"
    echo "QwenPaw collector installed (source: $QWENPAW_SOURCE_DIR, spool: $AGENT_INSIGHT_HOME/otel_data/qwenpaw)"
    echo "   Restart QwenPaw; the plugin is loaded by QwenPaw hooks."
fi

if [ "$LLAMAINDEX_READY" = "true" ]; then
    if ! PYTHONPATH="$LLAMAINDEX_SOURCE_DIR\${PYTHONPATH:+:$PYTHONPATH}" AGENT_INSIGHT_API_KEY="$AGENT_INSIGHT_API_KEY" "$LLAMAINDEX_PYTHON" -m agent_insight_llamaindex.cli configure --endpoint "$AGENT_INSIGHT_HOST"; then
        echo "❌ Unable to configure the LlamaIndex collector."
        LLAMAINDEX_READY=false
    fi
fi

# 6.3 Install Pi Agent collector
if [[ "$SELECTED_FRAMEWORKS" == *"pi-agent"* ]]; then
    echo "⏬ Installing Pi Agent collector..."
    export AGENT_INSIGHT_API_KEY
    export AGENT_INSIGHT_BASE_URL
    PI_INSTALLER="$(mktemp)"
    curl -fsSL "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/pi-agent" -o "$PI_INSTALLER" || { echo "❌ Pi collector installer download failed" >&2; exit 1; }
    if ! sh "$PI_INSTALLER"; then echo "❌ Pi / Goal Plus collector installation failed; resident-client success does not mean Trace setup succeeded. Preserve .agent-insight and review the error above." >&2; rm -f "$PI_INSTALLER"; exit 1; fi
    PI_AGENT_SETUP_OK=true
    rm -f "$PI_INSTALLER"
fi

# 6.30 Install MCTS xGovernor transparent proxy
if [ "$INSTALL_MCTS_XGOVERNOR" = "true" ]; then
    echo "⏬ Installing MCTS xGovernor transparent proxy..."
    export AGENT_INSIGHT_API_KEY
    export AGENT_INSIGHT_BASE_URL
    export AGENT_INSIGHT_MCTS_UPSTREAM_URL="$MCTS_XGOVERNOR_UPSTREAM"
    MCTS_INSTALLER="$(mktemp)"
    curl -fsSL "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/mcts-xgovernor" -o "$MCTS_INSTALLER"
    if ! sh "$MCTS_INSTALLER"; then rm -f "$MCTS_INSTALLER"; exit 1; fi
    MCTS_XGOVERNOR_SETUP_OK=true
    rm -f "$MCTS_INSTALLER"
fi

# 6.31 Install Agent Insight Goal Plus worker and relationship collector
if [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]]; then
    echo "⏬ Installing Agent Insight Goal Plus worker and relationship collector..."
    export AGENT_INSIGHT_API_KEY
    export AGENT_INSIGHT_BASE_URL
    export AGENT_INSIGHT_GOAL_PLUS_HOSTS="$GOAL_PLUS_HOSTS"
    GOAL_PLUS_INSTALLER="$(mktemp)"
    if curl -fsSL "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/goal-plus" -o "$GOAL_PLUS_INSTALLER" && sh "$GOAL_PLUS_INSTALLER"; then
        GOAL_PLUS_SETUP_OK=true
    else
        echo "Warning: Goal Plus worker and relationship collection is unavailable; the installed Pi main Trace collector was left unchanged."
    fi
    rm -f "$GOAL_PLUS_INSTALLER"
fi

if [ "$GOAL_PLUS_SETUP_OK" = "true" ] && [ -n "$GOAL_PLUS_HOSTS" ]; then
    GOAL_PLUS_SOURCE_PATH=""
    if [ -d "$SETUP_WORKING_DIR/.gp" ]; then GOAL_PLUS_SOURCE_PATH="$SETUP_WORKING_DIR/.gp"; fi
    if [ "$(basename "$SETUP_WORKING_DIR")" = ".gp" ]; then GOAL_PLUS_SOURCE_PATH="$SETUP_WORKING_DIR"; fi
    if [ -n "$GOAL_PLUS_SOURCE_PATH" ]; then
        echo "🔗 Attaching Goal Plus workspace: $GOAL_PLUS_SOURCE_PATH"
        GOAL_PLUS_COMMAND="$AGENT_INSIGHT_HOME/collectors/goal-plus/goal-plus-collector.cjs"
        if node "$GOAL_PLUS_COMMAND" attach "$GOAL_PLUS_SOURCE_PATH" && node "$GOAL_PLUS_COMMAND" scan && node "$GOAL_PLUS_COMMAND" start; then
            GOAL_PLUS_SOURCE_OK=true
        else
            echo "Warning: Goal Plus worker and relationship setup failed; native Pi main Trace collection is unchanged."
        fi
    else
        echo "ℹ️  No .gp found under the setup working directory. Main native Trace remains available; attach the current Goal Plus .gp to collect worker traces and relationships."
    fi
fi

# 6.34 Install Agent RAS runtime (additive; does not replace Trace collectors)
if { [ "$INSTALL_OPENCODE" = "true" ] && [ -z "$OPENCODE_PLUGIN_QUERY" ]; } || [ "$INSTALL_HERMES" = "true" ] || [ "$INSTALL_OPENCLAW" = "true" ] || [ "$INSTALL_XIAOO" = "true" ]; then
    echo "🛡️  Installing Agent RAS runtime..."
    install_agent_insight_ras "$AGENT_INSIGHT_HOST" "$AGENT_INSIGHT_API_KEY" || echo "⚠️  Agent RAS installation failed; telemetry setup will continue."
fi

# 6.35 Install Qoder CN product-family collectors
if [ "$INSTALL_QODER" = "true" ]; then
    if node "$QODER_DIST_DIR/qoder_setup.mjs" install --host="$AGENT_INSIGHT_HOST" --api-key="$AGENT_INSIGHT_API_KEY" --scope=user --product=cli --owner=cli && node "$QODER_DIST_DIR/qoder_setup.mjs" install --host="$AGENT_INSIGHT_HOST" --api-key="$AGENT_INSIGHT_API_KEY" --scope=user --product=desktop --owner=desktop && node "$QODER_DIST_DIR/qoder_setup.mjs" install --host="$AGENT_INSIGHT_HOST" --api-key="$AGENT_INSIGHT_API_KEY" --scope=user --product=jetbrains --owner=jetbrains && node "$QODER_DIST_DIR/qoder_work_setup.mjs" install --host="$AGENT_INSIGHT_HOST" --api-key="$AGENT_INSIGHT_API_KEY"; then
        echo "Qoder CN CLI/Desktop/JetBrains/Work collectors installed."
        echo ""
        QODER_PLUGIN_DIR="$AGENT_INSIGHT_HOME/packages/qoder"
        mkdir -p "$QODER_PLUGIN_DIR"
        download_qoder_plugin() {
            local label="$1" url="$2" target="$3" temp="\${3}.tmp.$$"
            if curl -fsSL "$url" -o "$temp"; then
                mv -f "$temp" "$target"
                echo "  Downloaded $label: $target"
                return 0
            else
                rm -f "$temp"
                echo "  Warning: $label could not be downloaded from $url"
                return 1
            fi
        }
        echo "Downloading Qoder CN plugin packages..."
        download_qoder_plugin "Qoder CN Desktop VSIX" "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qoder-desktop-vsix" "$QODER_PLUGIN_DIR/agent-insight-qoder-desktop.vsix" || true
        QODER_JETBRAINS_TARGET="$QODER_PLUGIN_DIR/agent-insight-qoder-jetbrains.zip"
        if ! download_qoder_plugin "Qoder for JetBrains ZIP" "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qoder-jetbrains-plugin" "$QODER_JETBRAINS_TARGET"; then
            if [ -n "$QODER_JETBRAINS_RELEASE_URL" ]; then
                echo "    Release attachment direct URL: $QODER_JETBRAINS_RELEASE_URL"
                echo "    Retrying from the Release attachment..."
                if ! download_qoder_plugin "Qoder for JetBrains ZIP (Release)" "$QODER_JETBRAINS_RELEASE_URL" "$QODER_JETBRAINS_TARGET"; then
                    echo "    Manual download (Linux/macOS):"
                    echo "      curl -fL \"$QODER_JETBRAINS_RELEASE_URL\" -o \"$QODER_JETBRAINS_TARGET\""
                fi
            else
                echo "    Release attachment direct URL is not configured on the Agent Insight server."
                echo "    Server administrator: set AGENT_INSIGHT_QODER_JETBRAINS_PACKAGE_URL to the trusted Release attachment URL, restart Agent Insight, and rerun setup."
            fi
        fi
        echo "    Desktop install: Qoder CN Desktop -> Extensions -> ... -> Install from VSIX."
        echo "    JetBrains package path: $QODER_JETBRAINS_TARGET"
        echo "    JetBrains install: Settings -> Plugins -> gear icon -> Install Plugin from Disk -> select the ZIP above."
        echo "    Restart the corresponding IDE after installing the downloaded package."
    else
        echo "Warning: Qoder CN collector installation did not complete; review the errors above."
    fi
fi

# 6.35 Configure Qwen Code native OTLP telemetry after Agent Insight credentials exist
if [ "$INSTALL_QWENCODE" = "true" ]; then
    node "$QWENCODE_PACKAGE_ROOT/scripts/qwencode-collector/install.mjs"
    echo "✅ Qwen Code native OTLP telemetry configured"
fi

# 6.4 Configure Agent Insight Hermes plugin
if [ "$INSTALL_HERMES" = "true" ]; then
    HERMES_HOME="\${HERMES_HOME:-$HOME/.hermes}"
    HERMES_PLUGIN_DIR="$HERMES_HOME/plugins/agent_insight_hermes"
    mkdir -p "$HERMES_PLUGIN_DIR"
    cat > "$HERMES_PLUGIN_DIR/config.json" <<HERMES_CONFIG_EOF
{
  "host": "\${AGENT_INSIGHT_HOST%/}",
  "api_key": "$AGENT_INSIGHT_API_KEY",
  "service_name": "hermes",
  "max_content_chars": 200000,
  "spool_dir": "$AGENT_INSIGHT_HOME/data/hermes-otel-spool",
  "log_file": "$AGENT_INSIGHT_HOME/logs/hermes-plugin.log"
}
HERMES_CONFIG_EOF
    echo "Agent Insight Hermes config written to $HERMES_PLUGIN_DIR/config.json"
fi

# 6.45 Configure JiuwenSwarm telemetry (workspace config/.env, read by the extension)
if [ "$INSTALL_JIUWEN" = "true" ]; then
    JW_HOME="\${JIUWENSWARM_DATA_DIR:-$HOME/.jiuwenswarm}"
    JW_ENV="$JW_HOME/config/.env"
    JW_EXT_PARENT="$JW_HOME/extensions"
    JW_OTLP_HOST="$AGENT_INSIGHT_HOST"
    case "$JW_OTLP_HOST" in http://*|https://*) ;; *) JW_OTLP_HOST="http://$JW_OTLP_HOST" ;; esac
    JW_OTLP_ENDPOINT="\${JW_OTLP_HOST%/}/api/ingest/otel/v1/traces"
    mkdir -p "$JW_HOME/config"
    touch "$JW_ENV"
    cp "$JW_ENV" "\${JW_ENV}.bak"
    # EXTENSION_DIRS: 保留既有(默认 jiuwenswarm/extensions) + 追加我们的目录(去重)
    PREV_EXT_DIRS=$(grep '^EXTENSION_DIRS=' "\${JW_ENV}.bak" | head -n 1 | cut -d'=' -f2-)
    # 去掉历史值可能带的成对双引号：jiuwenswarm 模板默认 EXTENSION_DIRS=""，
    # 直接拼接会写出 "";<dir>，python-dotenv 无法解析整行而丢弃 → 扩展目录失效。
    PREV_EXT_DIRS="\${PREV_EXT_DIRS#\\"}"; PREV_EXT_DIRS="\${PREV_EXT_DIRS%\\"}"
    if [ -z "$PREV_EXT_DIRS" ]; then PREV_EXT_DIRS="jiuwenswarm/extensions"; fi
    case ";$PREV_EXT_DIRS;" in
        *";$JW_EXT_PARENT;"*) NEW_EXT_DIRS="$PREV_EXT_DIRS" ;;
        *) NEW_EXT_DIRS="$PREV_EXT_DIRS;$JW_EXT_PARENT" ;;
    esac
    grep -v '^OTEL_ENABLED=' "\${JW_ENV}.bak" | grep -v '^AGENT_INSIGHT_OTLP_ENDPOINT=' | grep -v '^AGENT_INSIGHT_API_KEY=' | grep -v '^EXTENSION_DIRS=' > "$JW_ENV"
    echo "OTEL_ENABLED=true" >> "$JW_ENV"
    echo "AGENT_INSIGHT_OTLP_ENDPOINT=$JW_OTLP_ENDPOINT" >> "$JW_ENV"
    echo "AGENT_INSIGHT_API_KEY=$AGENT_INSIGHT_API_KEY" >> "$JW_ENV"
    echo "EXTENSION_DIRS=$NEW_EXT_DIRS" >> "$JW_ENV"
    rm -f "\${JW_ENV}.bak"
    echo "✅ JiuwenSwarm telemetry configured -> $JW_OTLP_ENDPOINT (service=jiuwenswarm)"
    echo "   重启 JiuwenSwarm（agentserver）后，agent/LLM/tool trace 自动上报。"
fi

# 6. Install Watcher Dependencies (only if OpenClaw watcher is selected)
if [ "$INSTALL_OPENCLAW" = "true" ]; then
    echo ""
    echo "📦 Installing watcher dependencies..."
    if command -v npm &> /dev/null; then
      cd "$AGENT_INSIGHT_HOME"
      if [ ! -f "package.json" ]; then
        echo '{"name": "agent-insight-watcher", "version": "1.0.0", "type": "module", "dependencies": {}}' > package.json
      fi
      npm install chokidar --save 2>/dev/null
      echo "✅ Dependencies installed"
    else
      echo "⚠️  npm not found. Skipping dependency installation."
    fi
fi

# 6.5 Configure Claude Code official OTel logs
if [ "$INSTALL_CLAUDE" = "true" ]; then
    agent_insight_write_script > "$AGENT_INSIGHT_HOME/claude_otel_env.sh" << 'CLAUDE_OTEL_EOF'
# Agent-Insight Claude Code OpenTelemetry integration
unalias claude 2>/dev/null || true

_skill_insight_claude_load_env() {
  if [ -f "$AGENT_INSIGHT_HOME/.env" ]; then
    set -a
    . "$AGENT_INSIGHT_HOME/.env"
    set +a
  fi
}

claude() {
  _skill_insight_claude_load_env
  local _si_host="\${AGENT_INSIGHT_HOST:-127.0.0.1:3000}"
  case "$_si_host" in http://*|https://*) ;; *) _si_host="http://$_si_host" ;; esac
  _si_host="\${_si_host%/}"
  mkdir -p "$AGENT_INSIGHT_HOME/claude_raw_bodies" 2>/dev/null || true
  env \\
    CLAUDE_CODE_ENABLE_TELEMETRY=1 \\
    OTEL_LOGS_EXPORTER=otlp \\
    OTEL_METRICS_EXPORTER="\${OTEL_METRICS_EXPORTER:-none}" \\
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/json \\
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT="$_si_host/api/ingest/otel/v1/logs" \\
    OTEL_EXPORTER_OTLP_HEADERS="x-witty-api-key=\${AGENT_INSIGHT_API_KEY:-}" \\
    OTEL_LOG_USER_PROMPTS=1 \\
    OTEL_LOG_TOOL_DETAILS=1 \\
    OTEL_LOG_TOOL_CONTENT=1 \\
    OTEL_LOG_RAW_API_BODIES="\${AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES:-file:$AGENT_INSIGHT_HOME/claude_raw_bodies}" \\
    claude "$@"
}
CLAUDE_OTEL_EOF
    SHELL_RC="$HOME/.zshrc"
    [ -f "$HOME/.bashrc" ] && SHELL_RC="$HOME/.bashrc"
    if [ -f "$SHELL_RC" ] && ! grep -Fq "$AGENT_INSIGHT_HOME/claude_otel_env.sh" "$SHELL_RC"; then
        echo "" >> "$SHELL_RC"
        echo "# Agent-Insight Claude Code OTel" >> "$SHELL_RC"
        echo "source \\"$AGENT_INSIGHT_HOME/claude_otel_env.sh\\"" >> "$SHELL_RC"
    fi
    echo "✅ Claude Code OTel env installed at $AGENT_INSIGHT_HOME/claude_otel_env.sh"
    echo "   Restart your terminal or run: source $AGENT_INSIGHT_HOME/claude_otel_env.sh"
    # 上下文补传器:system prompt 与 hook additionalContext 只在客户端本机磁盘上,
    # OTel 事件里没有(详见脚本头部注释),靠 Stop 等 hook 每轮异步补发,SessionEnd 最终兜底。
    echo "⏬ Downloading Claude Code context uploader..."
    if curl -sSf "$AGENT_INSIGHT_BASE_URL/api/setup/claude-context-uploader" -o "$AGENT_INSIGHT_HOME/claude_context_uploader.cjs"; then
        if command -v node &> /dev/null; then
            node "$AGENT_INSIGHT_HOME/claude_context_uploader.cjs" --install-hook || \
                echo "⚠️  注册 Claude 上下文补传 hook 失败,可稍后手动执行:node $AGENT_INSIGHT_HOME/claude_context_uploader.cjs --install-hook"
        else
            echo "⚠️  未找到 node,跳过 Claude 上下文补传 hook 注册(装好 node 后执行:node $AGENT_INSIGHT_HOME/claude_context_uploader.cjs --install-hook)"
        fi
    else
        echo "⚠️  下载上下文补传器失败,system prompt / hook 上下文将无法跨机上报"
    fi
    pkill -f "claude_watcher_client.ts" 2>/dev/null || true
    rm -f "$AGENT_INSIGHT_HOME/claude_watcher_client.ts" "$AGENT_INSIGHT_HOME/start_claude_watcher.sh" "$AGENT_INSIGHT_HOME/stop_claude_watcher.sh" "$AGENT_INSIGHT_HOME/claude_watcher.pid"
    echo "🧹 Removed legacy Claude session-file watcher if it was installed."
fi

${INFERENCE_PROXY_UNIX_SETUP_BLOCK.replaceAll("$FINAL_KEY", "$AGENT_INSIGHT_API_KEY")}

${CODEAGENT_UNIX_SETUP_BLOCK}

${ACTRAIL_UNIX_SETUP_BLOCK}

# 7. Create Watcher Startup/Stop Scripts
NEEDS_WATCHER_SCRIPTS=false
if [ "$INSTALL_OPENCLAW" = "true" ]; then
    NEEDS_WATCHER_SCRIPTS=true
fi

if [ "$NEEDS_WATCHER_SCRIPTS" = "true" ]; then
    echo ""
    echo "📝 Creating watcher management scripts..."

    # OpenClaw Watcher Start Script
    if [ "$INSTALL_OPENCLAW" = "true" ]; then
        agent_insight_write_script > "$AGENT_INSIGHT_HOME/start_openclaw_watcher.sh" << 'WATCHER_EOF'
#!/bin/bash
# Stop existing watcher if running
pkill -f "openclaw_watcher_client.ts" 2>/dev/null

# Start watcher in background
cd "$AGENT_INSIGHT_HOME" && nohup npx -y tsx "$AGENT_INSIGHT_HOME/openclaw_watcher_client.ts" > "$AGENT_INSIGHT_HOME/logs/openclaw_watcher.log" 2>&1 &
echo $! > "$AGENT_INSIGHT_HOME/openclaw_watcher.pid"
echo "OpenClaw watcher started with PID $(cat $AGENT_INSIGHT_HOME/openclaw_watcher.pid)"
WATCHER_EOF
        chmod +x "$AGENT_INSIGHT_HOME/start_openclaw_watcher.sh"
        echo "✅ OpenClaw watcher start script created"

        # OpenClaw Watcher Stop Script
        agent_insight_write_script > "$AGENT_INSIGHT_HOME/stop_openclaw_watcher.sh" << 'STOP_OPENCLAW_EOF'
#!/bin/bash
echo "Stopping OpenClaw watcher..."
pkill -f "openclaw_watcher_client.ts" 2>/dev/null
rm -f "$AGENT_INSIGHT_HOME/openclaw_watcher.pid"
echo "OpenClaw watcher stopped"
STOP_OPENCLAW_EOF
        chmod +x "$AGENT_INSIGHT_HOME/stop_openclaw_watcher.sh"
        echo "✅ OpenClaw watcher stop script created"
    fi

    # Combined Start Script - Dynamic generation
    agent_insight_write_script > "$AGENT_INSIGHT_HOME/start_watchers.sh" << 'WATCHER_HEADER'
#!/bin/bash
echo "Starting Agent-Insight watchers..."
WATCHER_HEADER

    if [ "$INSTALL_OPENCLAW" = "true" ]; then
        echo '"$AGENT_INSIGHT_HOME/start_openclaw_watcher.sh"' >> "$AGENT_INSIGHT_HOME/start_watchers.sh"
    fi

    echo 'echo "All watchers started!"' >> "$AGENT_INSIGHT_HOME/start_watchers.sh"
    chmod +x "$AGENT_INSIGHT_HOME/start_watchers.sh"
    echo "✅ Combined start script created"

    # Combined Stop Script - Dynamic generation
    agent_insight_write_script > "$AGENT_INSIGHT_HOME/stop_watchers.sh" << 'STOP_HEADER'
#!/bin/bash
echo "Stopping Agent-Insight watchers..."
STOP_HEADER

    if [ "$INSTALL_OPENCLAW" = "true" ]; then
        echo '"$AGENT_INSIGHT_HOME/stop_openclaw_watcher.sh"' >> "$AGENT_INSIGHT_HOME/stop_watchers.sh"
    fi

    echo 'echo "All watchers stopped!"' >> "$AGENT_INSIGHT_HOME/stop_watchers.sh"
    chmod +x "$AGENT_INSIGHT_HOME/stop_watchers.sh"
    echo "✅ Combined stop script created"
fi

# 8. Start Watchers Now
if [ "$NEEDS_WATCHER_SCRIPTS" = "true" ]; then
    echo ""
    echo "🚀 Starting telemetry watchers..."
    if command -v npx &> /dev/null; then
        "$AGENT_INSIGHT_HOME/start_watchers.sh"
    else
        echo "⚠️  Node.js (npx) not found. Skipping watcher startup."
    fi
fi

if [[ ",$SELECTED_FRAMEWORKS," == *",pi-agent,"* ]] || [[ ",$SELECTED_FRAMEWORKS," == *",xiaoo,"* ]]; then
    echo "🖥️  Registering resident client and preparing native Benchmark backend..."
    if ! install_agent_insight_client "$AGENT_INSIGHT_HOST" "$AGENT_INSIGHT_API_KEY"; then
        echo "❌ 常驻客户端安装失败，请修复错误后重新执行同一命令"
        exit 1
    fi
fi

# 10. Final Summary
echo ""
GOAL_PLUS_TRACE_READY=true
if [[ ",$GOAL_PLUS_HOSTS," == *",pi,"* ]] && [ "$PI_AGENT_SETUP_OK" != "true" ]; then GOAL_PLUS_TRACE_READY=false; fi
if [ "$INSTALL_MCTS_XGOVERNOR" = "true" ] && [ "$MCTS_XGOVERNOR_SETUP_OK" != "true" ]; then
    echo "❌ Agent-Insight Telemetry: NOT READY (MCTS xGovernor proxy setup failed)"
elif [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]] && [ -n "$GOAL_PLUS_HOSTS" ] && [ "$GOAL_PLUS_TRACE_READY" != "true" ]; then
    echo "❌ Agent-Insight Telemetry: NOT READY (Goal Plus native Trace collector setup failed)"
elif [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]] && [ -z "$GOAL_PLUS_HOSTS" ] && [ "$GOAL_PLUS_SETUP_OK" != "true" ]; then
    echo "⚠️  Agent-Insight Telemetry: PARTIAL"
else
    echo "🌟 Agent-Insight Telemetry: READY"
fi
echo "------------------------------------------------"
echo "Installed Components:"
if [ "$INSTALL_OPENCODE" = "true" ]; then
    echo "  ✅ OpenCode Plugin: $OPENCODE_CONFIG_DIR/plugins/Witty-Skill-Insight.ts"
    echo "  ✅ OpenCode Command: ~/.config/opencode/commands/si-optimizer.md"
fi
if [ "$INSTALL_CLAUDE" = "true" ]; then
    echo "  ✅ Claude Code OTel: ~/.agent-insight/claude_otel_env.sh"
fi
if [ "$INSTALL_CODEAGENT" = "true" ]; then
    echo "  ✅ CodeAgent OTel: ~/.agent-insight/codeagent_otel_env.sh"
fi
if [ "$INSTALL_HERMES" = "true" ]; then
    echo "  ✅ Agent Insight Hermes Plugin: \${HERMES_HOME:-$HOME/.hermes}/plugins/agent_insight_hermes/config.json"
fi
if [ "$INSTALL_OPENCLAW" = "true" ]; then
    echo "  ✅ OpenClaw Watcher: ~/.agent-insight/openclaw_watcher_client.ts"
fi
if [ "$INSTALL_JIUWEN" = "true" ]; then
    echo "  ✅ JiuwenSwarm Extension: \${JIUWENSWARM_DATA_DIR:-$HOME/.jiuwenswarm}/extensions/agent-insight-observability (telemetry in config/.env)"
fi
if [ "$LLAMAINDEX_READY" = "true" ]; then
    echo "  ✅ LlamaIndex Trace Collector: $LLAMAINDEX_SOURCE_DIR"
fi
if [ "$INSTALL_TRAE" = "true" ]; then
    echo "  [OK] Trae IDE Collector: installed"
fi
if [ "$INSTALL_ACTRAIL" = "true" ] && [ "$ACTRAIL_SETUP_OK" = "true" ]; then
    echo "  ✅ AcTrail otel-http: ~/.agent-insight/actrail/otel-http.config.toml"
fi
if [[ "$SELECTED_FRAMEWORKS" == *"pi-agent"* ]]; then
    echo "  ✅ Pi Agent Collector: ~/.agent-insight/collectors/pi-agent"
fi
if [ "$MCTS_XGOVERNOR_SETUP_OK" = "true" ]; then
    echo "  ✅ MCTS xGovernor Proxy: ~/.agent-insight/collectors/mcts-xgovernor-proxy"
elif [ "$INSTALL_MCTS_XGOVERNOR" = "true" ]; then
    echo "  ❌ MCTS xGovernor Proxy: not installed"
fi
if [ -n "$GOAL_PLUS_HOSTS" ] && [ "$GOAL_PLUS_TRACE_READY" = "true" ]; then echo "  ✅ Goal Plus native Trace: ready via $GOAL_PLUS_HOSTS"; fi
if [ -n "$GOAL_PLUS_HOSTS" ] && [ "$GOAL_PLUS_TRACE_READY" != "true" ]; then echo "  ❌ Goal Plus native Trace: collector setup is not ready"; fi
if [ "$GOAL_PLUS_SOURCE_OK" = "true" ]; then echo "  ✅ Goal Plus worker relationships: workspace attached; watcher started"; fi
if [ "$GOAL_PLUS_SETUP_OK" = "true" ] && [ "$GOAL_PLUS_SOURCE_OK" != "true" ]; then echo "  ⚠️  Goal Plus worker relationships: collector installed; attach a current .gp workspace"; fi
if [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]] && [ "$GOAL_PLUS_SETUP_OK" != "true" ]; then echo "  ⚠️  Goal Plus worker and relationship collector: not installed"; fi
if [ -n "$AUTO_ADDED_FRAMEWORKS" ]; then
    echo "  ℹ️  Trace collectors configured for Goal Plus: $AUTO_ADDED_FRAMEWORKS"
fi
if [ "$INSTALL_CODEX" = "true" ]; then
    echo "  ✅ Codex Collector: ~/.agent-insight/collectors/codex"
fi
if [ "$INSTALL_QWENPAW" = "true" ]; then
    echo "  ✅ QwenPaw Collector: bundled hook plugin (spool $AGENT_INSIGHT_HOME/otel_data/qwenpaw)"
fi
if [ "$DEEPSEEK_HARNESS_SETUP_OK" = "true" ]; then
    echo "  ✅ DeepSeek Harness observability: headless + web profiles"
fi

if [ "$NEEDS_WATCHER_SCRIPTS" = "true" ]; then
    echo ""
    echo "Watcher Management:"
    echo "  Start all:    ~/.agent-insight/start_watchers.sh"
    echo "  Stop all:     ~/.agent-insight/stop_watchers.sh"
    if [ "$INSTALL_OPENCLAW" = "true" ]; then
        echo "  Start OpenClaw: ~/.agent-insight/start_openclaw_watcher.sh"
        echo "  Stop OpenClaw:  ~/.agent-insight/stop_openclaw_watcher.sh"
    fi
    echo "  Logs:         ~/.agent-insight/logs/"
fi

echo ""
echo "Usage:"
if [ "$INSTALL_OPENCODE" = "true" ]; then
    echo "  1. Run: opencode run 'hello'"
fi
if [ "$INSTALL_CLAUDE" = "true" ]; then
    echo "  2. Restart terminal, then run: claude"
fi
if [ "$INSTALL_CODEAGENT" = "true" ]; then
    echo "  3. Restart terminal, then run: codeagent"
fi
if [ "$INSTALL_HERMES" = "true" ]; then
    echo "  3. Restart Hermes or start a new Hermes conversation"
fi
if [ "$INSTALL_TRAE" = "true" ]; then
    echo "  6. Restart TRAE IDE to activate the collector"
fi
if [ "$INSTALL_OPENCLAW" = "true" ]; then
    echo "  4. OpenClaw will automatically monitor and upload telemetry"
fi
if [ "$INSTALL_JIUWEN" = "true" ]; then
    echo "  5. Restart JiuwenSwarm (agentserver), then start a conversation"
fi
if [ "$LLAMAINDEX_READY" = "true" ]; then
    echo "  6. Restart terminal, then run: \"$AGENT_INSIGHT_LLAMAINDEX_PYTHON\" -m agent_insight_llamaindex.cli run -- \"$AGENT_INSIGHT_LLAMAINDEX_PYTHON\" app.py"
fi
if [ "$INSTALL_ACTRAIL" = "true" ] && [ "$ACTRAIL_SETUP_OK" = "true" ]; then
    echo "  7. Use actrailctl launch as usual; AcTrail will upload automatically"
fi
if [ "$INSTALL_CODEX" = "true" ]; then
    echo "  8. Start Codex, run /hooks, and trust the Agent Insight handlers"
fi
if [ "$INSTALL_QWENPAW" = "true" ]; then
    echo "  9. Restart QwenPaw, then run a conversation"
fi
if [ "$MCTS_XGOVERNOR_SETUP_OK" = "true" ]; then
    echo "  9. Run MCTS through the proxy: ~/.local/bin/agent-insight-mcts-run --strict -- bash run_union.sh [args...]"
fi
if [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]] && [ -n "$GOAL_PLUS_HOSTS" ]; then
    echo "  10. Run your existing Goal Plus installation through $GOAL_PLUS_HOSTS as usual; Agent Insight does not install or modify Goal Plus"
fi
if [[ "$SELECTED_FRAMEWORKS" == *"goal-plus"* ]]; then
    echo "      Worker relationship collection: goal-plus-collector attach /absolute/path/to/workspace/.gp && goal-plus-collector scan && goal-plus-collector start"
fi
if [ "$DEEPSEEK_HARNESS_SETUP_OK" = "true" ]; then
    echo "  9. Start a new dsh session"
fi
echo "------------------------------------------------"
`;

    return new NextResponse(script, {
        headers: {
            'Content-Type': 'text/x-shellscript',
        },
    });
}

function generatePowerShellScript(
    baseUrl: string,
    hostParam: string,
    apiKey: string,
    preselected: { value: string; label: string }[],
    llamaIndexVenv: string,
    llamaIndexPythonMode: string,
    mctsUpstream: string,
    goalPlusHosts: GoalPlusHost[],
    autoAddedFrameworks: string[],
): NextResponse {
    const qoderJetBrainsPackageUrl = configuredQoderJetBrainsPackageUrl();
    const selectedFrameworks = preselected.map(framework => framework.value).join(',');
    const frameworksPreselected = preselected.length > 0;
    const script = [
        SETUP_POWERSHELL_HOME,
        '# =============================================================================',
        '# Skill-insight Auto Setup (Non-Interactive) - PowerShell',
        '# =============================================================================',
        '',
        '$AGENT_INSIGHT_HOST = "' + powerShellDoubleQuoted(hostParam) + '"',
        '$AGENT_INSIGHT_BASE_URL = "' + powerShellDoubleQuoted(baseUrl) + '"',
        '$AGENT_INSIGHT_API_KEY = "' + powerShellDoubleQuoted(apiKey) + '"',
        '$MCTS_XGOVERNOR_UPSTREAM = "' + powerShellDoubleQuoted(mctsUpstream) + '"',
        '$SETUP_WORKING_DIR = (Get-Location).Path',
        '$GOAL_PLUS_HOSTS = "' + powerShellDoubleQuoted(goalPlusHosts.join(',')) + '"',
        '$AUTO_ADDED_FRAMEWORKS = "' + powerShellDoubleQuoted(autoAddedFrameworks.join(',')) + '"',
        '$QODER_JETBRAINS_RELEASE_URL = "' + powerShellDoubleQuoted(qoderJetBrainsPackageUrl) + '"',
        '',
        'Write-Host "🚀 Fetching Skill-insight telemetry components from $AGENT_INSIGHT_BASE_URL..."',
        '',
        '# 0. Check Node.js version',
        '$nodeCmd = Get-Command node -ErrorAction SilentlyContinue',
        'if (-not $nodeCmd) {',
        '    Write-Host "❌ Error: Node.js is not installed." -ForegroundColor Red',
        '    Write-Host "   Skill-insight requires Node.js 20 or higher."',
        '    Write-Host "   Please install Node.js: https://nodejs.org/"',
        '    exit 1',
        '}',
        '',
        '$nodeVersion = (node -v 2>$null) -replace "^v", ""',
        '$nodeMajor = $nodeVersion.Split(".")[0]',
        'if ([int]$nodeMajor -lt 20) {',
        '    Write-Host "❌ Error: Node.js version $nodeVersion is not supported." -ForegroundColor Red',
        '    Write-Host "   Skill-insight requires Node.js 20 or higher."',
        '    Write-Host "   Please upgrade your Node.js version: https://nodejs.org/"',
        '    exit 1',
        '}',
        'Write-Host "✅ Node.js version: $nodeVersion"',
        '',
        '# 1. Setup Directories',
        '$skillInsightDir = $env:AGENT_INSIGHT_HOME',
        '$skillInsightLogsDir = Join-Path $skillInsightDir "logs"',
        '$opencodePluginsDir = Join-Path $env:USERPROFILE ".opencode\\plugins"',
        '$opencodeSkillsDir = Join-Path $env:USERPROFILE ".opencode\\skills"',
        '$claudeProjectsDir = Join-Path $env:USERPROFILE ".claude\\projects"',
        '$openclawAgentsDir = Join-Path $env:USERPROFILE ".openclaw\\agents"',
        '',
        'New-Item -ItemType Directory -Force -Path $skillInsightDir | Out-Null',
        'New-Item -ItemType Directory -Force -Path $skillInsightLogsDir | Out-Null',
        'New-Item -ItemType Directory -Force -Path $opencodeSkillsDir | Out-Null',
        'New-Item -ItemType Directory -Force -Path $claudeProjectsDir | Out-Null',
        'New-Item -ItemType Directory -Force -Path $openclawAgentsDir | Out-Null',
        'New-Item -ItemType Directory -Force -Path ".opencode\\skills" | Out-Null',
        'Write-Host "📂 Created necessary directories"',
        '',
        '# 2. Framework selection',
        '$FRAMEWORKS_PRESELECTED = ' + (frameworksPreselected ? '$true' : '$false'),
        '$SELECTED_FRAMEWORKS = "' + powerShellDoubleQuoted(selectedFrameworks) + '"',
        'if ($FRAMEWORKS_PRESELECTED) {',
        '    Write-Host "✅ 将安装预选组件: $SELECTED_FRAMEWORKS"',
        '} else {',
        '# 2b. Interactive Framework Selection with inquirer',
        'Write-Host ""',
        '',
        '$SELECTOR_SCRIPT = Join-Path $skillInsightDir "framework_selector.mjs"',
        '$SELECTOR_RESULT = Join-Path $skillInsightDir ".selector_result"',
        '',
        '# Install inquirer and tsx if not already installed',
        'Set-Location $skillInsightDir',
        'if (-not (Test-Path "node_modules\\inquirer") -or -not (Test-Path "node_modules\\tsx")) {',
        '    Write-Host "📦 Installing dependencies for interactive selection..."',
        '    npm install inquirer tsx --save 2>$null',
        '}',
        '',
        '$selectorLines = @(',
        '    "import inquirer from \'inquirer\';"',
        '    "import fs from \'fs\';"',
        '    ""',
        '    "const frameworks = ["',
        '    "    { name: \'OpenCode\', value: \'opencode\' },"',
        '    "    { name: \'Claude Code\', value: \'claude\' },"',
        '    "    { name: \'CodeAgent\', value: \'codeagent\' },"',
        '    "    { name: \'Hermes\', value: \'hermes\' },"',
        '    "    { name: \'OpenClaw\', value: \'openclaw\' },"',
        '    "    { name: \'xiaoO\', value: \'xiaoo\' },"',
        '    "    { name: \'JiuwenSwarm\', value: \'jiuwen\' },"',
        '    "    { name: \'LlamaIndex\', value: \'llamaindex\' },"',
        '    "    { name: \'Qoder CN product family\', value: \'qoder\' },"',
        '    "    { name: \'Trae IDE\', value: \'trae\' },"',
        '    "    { name: \'AcTrail\', value: \'actrail\' },"',
        '    "    { name: \'Pi Agent\', value: \'pi-agent\' },"',
        '    "    { name: \'Codex\', value: \'codex\' },"',
        '    "    { name: \'Qwen Code\', value: \'qwencode\' },"',
        '    "    { name: \'DeepSeek Harness\', value: \'deepseek-harness\' },"',
        '    "    { name: \'QwenPaw\', value: \'qwenpaw\' },"',
        '    "    { name: \'MCTS (xGovernor)\', value: \'mcts-xgovernor\' },"',
        '    "    { name: \'WorkBuddy\', value: \'workbuddy\' },"',
        '    "    { name: \'Dify\', value: \'dify\' }"',
        '    "];"',
        '    ""',
        '    "async function select() {"',
        '    "    console.log(\'\');"',
        '    "    console.log(\'\\x1b[36m%s\\x1b[0m\', \'╔══════════════════════════════════════════════════════════╗\');"',
        '    "    console.log(\'\\x1b[36m%s\\x1b[0m\', \'║                                                          ║\');"',
        '    "    console.log(\'\\x1b[1m\\x1b[36m%s\\x1b[0m\', \'║                 ✨ Skill-insight ✨                      ║\');"',
        '    "    console.log(\'\\x1b[36m%s\\x1b[0m\', \'║                                                          ║\');"',
        '    "    console.log(\'\\x1b[36m%s\\x1b[0m\', \'╚══════════════════════════════════════════════════════════╝\');"',
        '    "    console.log(\'\');"',
        '    "    console.log(\'\\x1b[90m%s\\x1b[0m\', \'  提示: ↑↓ 移动  |  空格 选择  |  a 全选  |  i 反选  |  Enter 确认\');"',
        '    "    console.log(\'\');"',
        '    ""',
        '    "    const answers = await inquirer.prompt(["',
        '    "        {"',
        '    "            type: \'checkbox\',"',
        '    "            name: \'frameworks\',"',
        '    "            message: \'集成到：\',"',
        '    "            choices: frameworks,"',
        '    "            pageSize: 10,"',
        '    "            loop: false"',
        '    "        }"',
        '    "    ]);"',
        '    ""',
        '    "    const selected = answers.frameworks;"',
        '    "    "',
        '    "    if (selected.length > 0) {"',
        '    "        console.log(\'\');"',
        '    "        console.log(\'\\x1b[32m%s\\x1b[0m\', \'✅ 将安装以下组件:\');"',
        '    "        selected.forEach(fw => {"',
        '    "            const name = frameworks.find(f => f.value === fw)?.name || fw;"',
        '    "            console.log(\'\\x1b[32m%s\\x1b[0m\', \'   • \' + name);"',
        '    "        });"',
        '    "        console.log(\'\');"',
        '    "    } else {"',
        '    "        console.log(\'\');"',
        '    "        console.log(\'\\x1b[33m%s\\x1b[0m\', \'⚠️  未选择任何组件，将不进行安装。\');"',
        '    "        console.log(\'\');"',
        '    "    }"',
        '    ""',
        '    "    // Write result to file for PowerShell to read"',
        '    "    const resultFile = process.env.SELECTOR_RESULT_FILE || process.env.USERPROFILE + \'\\\\.agent-insight\\\\.selector_result\';"',
        '    "    fs.writeFileSync(resultFile, selected.join(\',\'));"',
        '    "}"',
        '    ""',
        '    "select().catch(err => {"',
        '    "    console.error(\'Error:\', err);"',
        '    "    process.exit(1);"',
        '    "});"',
        ')',
        '$selectorContent = $selectorLines -join [char]10',
        'Set-Content -Path $SELECTOR_SCRIPT -Value $selectorContent -Encoding UTF8',
        '',
        '# Run the selector interactively',
        '$env:SELECTOR_RESULT_FILE = $SELECTOR_RESULT',
        'Set-Location $skillInsightDir',
        './node_modules/.bin/tsx $SELECTOR_SCRIPT',
        '',
        '# Read the selection result from file',
        'if (Test-Path $SELECTOR_RESULT) {',
        '    $SELECTED_FRAMEWORKS = Get-Content $SELECTOR_RESULT',
        '    Remove-Item $SELECTOR_RESULT -Force',
        '} else {',
        '    $SELECTED_FRAMEWORKS = ""',
        '}',
        '}',
        '',
        '# Legacy Goal Plus selection is now a Pi installation alias.',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") {',
        '    $SELECTED_FRAMEWORKS = (($SELECTED_FRAMEWORKS -split "," | ForEach-Object { if ($_ -eq "goal-plus") { "pi-agent" } else { $_ } } | Select-Object -Unique) -join ",")',
        '}',
        '',
        '# Set installation flags based on selection',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)dify(,|$)") { ' + DIFY_WINDOWS_SETUP + ' }',
        '$INSTALL_OPENCODE = $false',
        '$INSTALL_CLAUDE = $false',
        '$INSTALL_CODEAGENT = $false',
        '$INSTALL_HERMES = $false',
        '$INSTALL_OPENCLAW = $false',
        '$INSTALL_XIAOO = $false',
        '$INSTALL_JIUWEN = $false',
        '$INSTALL_LLAMAINDEX = $false',
        '$LLAMAINDEX_READY = $false',
        '$INSTALL_QODER = $false',
        '$INSTALL_TRAE = $false',
        '$INSTALL_ACTRAIL = $false',
        '$INSTALL_CODEX = $false',
        '$INSTALL_QWENCODE = $false',
        '$INSTALL_DEEPSEEK_HARNESS = $false',
        '$INSTALL_QWENPAW = $false',
        '$INSTALL_WORKBUDDY = $false',
        '$INSTALL_MCTS_XGOVERNOR = $false',
        '$MCTS_XGOVERNOR_SETUP_OK = $false',
        '$CODEX_SETUP_OK = $false',
        '$PI_AGENT_SETUP_OK = $false',
        '$GOAL_PLUS_SETUP_OK = $false',
        '$GOAL_PLUS_SOURCE_OK = $false',
        '',
        'if ($SELECTED_FRAMEWORKS -match "opencode") {',
        '    $INSTALL_OPENCODE = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "claude") {',
        '    $INSTALL_CLAUDE = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "codeagent") {',
        '    $INSTALL_CODEAGENT = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "hermes") {',
        '    $INSTALL_HERMES = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "openclaw") {',
        '    $INSTALL_OPENCLAW = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "xiaoo") {',
        '    $INSTALL_XIAOO = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "jiuwen") {',
        '    $INSTALL_JIUWEN = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "llamaindex") {',
        '    $INSTALL_LLAMAINDEX = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "qoder") {',
        '    $INSTALL_QODER = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "trae") {',
        '    $INSTALL_TRAE = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "actrail") {',
        '    $INSTALL_ACTRAIL = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "codex") {',
        '    $INSTALL_CODEX = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "qwencode") {',
        '    $INSTALL_QWENCODE = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "deepseek-harness") {',
        '    $INSTALL_DEEPSEEK_HARNESS = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "qwenpaw") {',
        '    $INSTALL_QWENPAW = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "workbuddy") {',
        '    $INSTALL_WORKBUDDY = $true',
        '}',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)mcts-xgovernor(,|$)") {',
        '    $INSTALL_MCTS_XGOVERNOR = $true',
        '}',
        '',
        '# Exit if nothing selected',
        'if (-not $INSTALL_OPENCODE -and -not $INSTALL_CLAUDE -and -not $INSTALL_CODEAGENT -and -not $INSTALL_HERMES -and -not $INSTALL_OPENCLAW -and -not $INSTALL_XIAOO -and -not $INSTALL_JIUWEN -and -not $INSTALL_LLAMAINDEX -and -not $INSTALL_QODER -and -not $INSTALL_TRAE -and -not $INSTALL_ACTRAIL -and -not $INSTALL_CODEX -and -not $INSTALL_QWENCODE -and -not $INSTALL_DEEPSEEK_HARNESS -and -not $INSTALL_QWENPAW -and -not $INSTALL_WORKBUDDY -and -not $INSTALL_MCTS_XGOVERNOR) {',
        '    Write-Host "⚠️  未选择任何框架组件，将跳过插件安装。"',
        '    Write-Host "   继续执行配置步骤..."',
        '    Write-Host ""',
        '}',
        '',
        '# 3. Download Components',
        'if ($INSTALL_OPENCODE) {',
        '    Write-Host "⏬ Downloading OpenCode Plugin..."',
        '    $opencodeConfigDir = Join-Path $env:USERPROFILE ".config\\opencode"',
        '    New-Item -ItemType Directory -Path (Join-Path $opencodeConfigDir "plugins") -Force | Out-Null',
        '    Remove-Item -Path (Join-Path $opencodeConfigDir "plugins\\Skill-Insight.ts") -Force -ErrorAction SilentlyContinue',
        '    Remove-Item -Path (Join-Path $opencodeConfigDir "plugins\\Witty-Skill-Insight.ts") -Force -ErrorAction SilentlyContinue',
        '    Remove-Item -Path (Join-Path $opencodePluginsDir "Skill-Insight.ts") -Force -ErrorAction SilentlyContinue',
        '    Remove-Item -Path (Join-Path $opencodePluginsDir "Witty-Skill-Insight.ts") -Force -ErrorAction SilentlyContinue',
        '    $opencodePluginQuery = ""',
        '    if (Get-Command opencode -ErrorAction SilentlyContinue) {',
        '        $opencodeInstalledVersion = (& opencode --version 2>$null | Out-String).Trim()',
        '        if ($opencodeInstalledVersion -match "^\\s*(opencode\\s+)?v?2\\.") { $opencodePluginQuery = "?apiVersion=2" }',
        '    }',
        "    if ($opencodePluginQuery) {",
        "        $legacyRas = Test-Path (Join-Path $opencodeConfigDir \"plugins\\agent-insight-ras.js\")",
        "        foreach ($name in @(\"opencode.json\", \"opencode.jsonc\")) {",
        "            $configPath = Join-Path $opencodeConfigDir $name",
        "            if ((Test-Path $configPath) -and (Select-String -LiteralPath $configPath -SimpleMatch \"agent-insight-ras\" -Quiet)) { $legacyRas = $true }",
        "        }",
        "        if ($legacyRas) { Write-Host \"⚠️  检测到旧 agent-insight-ras，OpenCode 2.x 不兼容。请先备份 $opencodeConfigDir，再移走 plugins/agent-insight-ras.js 并移除配置中对应的 plugin 条目；保留其他插件、模型和自定义 Agent 配置。\" }",
        "    }",
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/opencode$opencodePluginQuery" -OutFile (Join-Path $opencodeConfigDir "plugins\\Witty-Skill-Insight.ts")',
        '    Write-Host "⏬ Downloading OpenCode Uploader..."',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/opencode-uploader" -OutFile (Join-Path $skillInsightDir "opencode_uploader_client.js")',
        '    if (-not $opencodePluginQuery) {',
        '    Write-Host "⏬ Downloading OpenCode TUI Plugin..."',
        '    $tuiPluginPath = Join-Path $opencodeConfigDir "plugins\\Witty-Skill-Insight.tui.tsx"',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/opencode-tui" -OutFile $tuiPluginPath',
        '    $tuiConfigFile = Join-Path $opencodeConfigDir "tui.json"',
        '    try {',
        '        $data = @{}',
        '        if (Test-Path $tuiConfigFile) {',
        '            $raw = Get-Content $tuiConfigFile -Raw',
        '            if ($raw -and $raw.Trim()) { $data = $raw | ConvertFrom-Json }',
        '        }',
        '        if (-not $data.plugin) { $data | Add-Member -MemberType NoteProperty -Name plugin -Value @() -Force }',
        '        if ($data.plugin -notcontains $tuiPluginPath) { $data.plugin += $tuiPluginPath }',
        '        $data | ConvertTo-Json -Depth 10 | Set-Content -Path $tuiConfigFile -Encoding UTF8',
        '    } catch {',
        '        Write-Host "⚠️  Failed to patch tui.json for TUI plugin."',
        '    }',
        '    }',
        '}',
        '',
        'if ($INSTALL_CLAUDE) {',
        '    Write-Host "🛰️  Claude Code will use official OpenTelemetry logs; no session-file watcher is required."',
        '}',
        '',
        'if ($INSTALL_HERMES) {',
        '    Write-Host "Installing Agent Insight Hermes plugin..."',
        '    $hermesHome = if ($env:HERMES_HOME) { $env:HERMES_HOME } else { Join-Path $env:USERPROFILE ".hermes" }',
        '    $hermesPluginDir = Join-Path $hermesHome "plugins\\agent_insight_hermes"',
        '    New-Item -ItemType Directory -Path $hermesPluginDir -Force | Out-Null',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/hermes-plugin" -OutFile (Join-Path $hermesPluginDir "__init__.py")',
        '    @("name: agent_insight_hermes", "version: 0.2.0", "description: Agent Insight telemetry for Hermes", "provides_hooks:", "  - pre_llm_call", "  - post_llm_call", "  - pre_api_request", "  - post_api_request", "  - api_request_error", "  - pre_tool_call", "  - post_tool_call", "  - subagent_start", "  - subagent_stop", "  - on_session_end") | Set-Content -Path (Join-Path $hermesPluginDir "plugin.yaml") -Encoding UTF8',
        '    $hermesCmd = Get-Command hermes -ErrorAction SilentlyContinue',
        '    if ($hermesCmd) {',
        '        & $hermesCmd.Source plugins enable agent_insight_hermes --no-allow-tool-override',
        '    } else {',
        '        Write-Host "Warning: hermes command not found. The plugin files were installed; enable agent_insight_hermes after installing Hermes."',
        '    }',
        '}',
        '',
        'if ($INSTALL_OPENCLAW) {',
        '    Write-Host "⏬ Downloading OpenClaw Watcher..."',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/openclaw-watcher" -OutFile (Join-Path $skillInsightDir "openclaw_watcher_client.ts")',
        '}',
        '',
        'if ($INSTALL_JIUWEN) {',
        '    Write-Host "⏬ Installing Agent-insight JiuwenSwarm extension..."',
        '    $jwHome = if ($env:JIUWENSWARM_DATA_DIR) { $env:JIUWENSWARM_DATA_DIR } else { Join-Path $env:USERPROFILE ".jiuwenswarm" }',
        '    $jwExtDir = Join-Path $jwHome "extensions\\agent-insight-observability"',
        '    New-Item -ItemType Directory -Path $jwExtDir -Force | Out-Null',
        '    New-Item -ItemType Directory -Path (Join-Path $jwHome "config") -Force | Out-Null',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/jiuwen-extension" -OutFile (Join-Path $jwExtDir "extension.py")',
        '    @(\'id: agent-insight-observability\', \'name: agent-insight-observability\', \'version: 0.1.0\', \'description: Zero-code observability onboarding for JiuwenSwarm via agent-core OTLP.\', \'author: agent-insight\', \'min_jiuwenswarm_version: "0.2.0"\', \'dependencies: {}\', \'config_schema:\', \'  type: object\') | Set-Content -Path (Join-Path $jwExtDir "extension.yaml") -Encoding UTF8',
        '    Write-Host "✅ JiuwenSwarm extension installed at $jwExtDir"',
        '}',
        '',
        'if ($INSTALL_LLAMAINDEX) {',
        '    $llamaIndexConfiguredVenv = "' + powerShellDoubleQuoted(llamaIndexVenv) + '"',
        '    $llamaIndexConfiguredMode = "' + powerShellDoubleQuoted(llamaIndexPythonMode) + '"',
        '    $llamaIndexVenv = ""',
        '    $llamaIndexPython = ""',
        '    if ($llamaIndexConfiguredMode -eq "venv") {',
        '        $llamaIndexVenv = $llamaIndexConfiguredVenv',
        '    } elseif ($llamaIndexConfiguredMode -eq "global") {',
        '        $llamaIndexPythonMode = "global PATH"',
        '    } else {',
        '        $llamaIndexPython = $env:AGENT_INSIGHT_LLAMAINDEX_PYTHON',
        '        if (-not $llamaIndexPython) { $llamaIndexVenv = if ($env:AGENT_INSIGHT_LLAMAINDEX_VENV) { $env:AGENT_INSIGHT_LLAMAINDEX_VENV } else { $llamaIndexConfiguredVenv } }',
        '    }',
        '    if ($llamaIndexVenv) {',
        '        $llamaIndexVenv = [Environment]::ExpandEnvironmentVariables($llamaIndexVenv)',
        '        if ($llamaIndexVenv -eq "~") { $llamaIndexVenv = $env:USERPROFILE } elseif ($llamaIndexVenv.StartsWith("~\\")) { $llamaIndexVenv = Join-Path $env:USERPROFILE $llamaIndexVenv.Substring(2) }',
        '    }',
        '    if (-not $llamaIndexPythonMode) { $llamaIndexPythonMode = "explicit interpreter" }',
        '    if (-not $llamaIndexPython -and $llamaIndexVenv) {',
        '        $llamaIndexPythonMode = "virtual environment"',
        '        $venvPython = Join-Path $llamaIndexVenv "Scripts\\python.exe"',
        '        $posixVenvPython = Join-Path $llamaIndexVenv "bin\\python"',
        '        if (Test-Path -LiteralPath $venvPython -PathType Leaf) { $llamaIndexPython = $venvPython } elseif (Test-Path -LiteralPath $posixVenvPython -PathType Leaf) { $llamaIndexPython = $posixVenvPython }',
        '    } elseif (-not $llamaIndexPython) {',
        '        $llamaIndexPythonMode = "global PATH"',
        '        $pyLauncher = Get-Command py -CommandType Application -ErrorAction SilentlyContinue',
        '        if ($pyLauncher) {',
        '            $detectedPython = & $pyLauncher.Source -3 -c "import sys; print(sys.executable)" 2>$null',
        '            if ($LASTEXITCODE -eq 0 -and $detectedPython) { $llamaIndexPython = [string]($detectedPython | Select-Object -First 1) }',
        '        }',
        '        if (-not $llamaIndexPython) {',
        '            $pythonCommand = Get-Command python -CommandType Application -ErrorAction SilentlyContinue',
        '            if ($pythonCommand) { $llamaIndexPython = $pythonCommand.Source }',
        '        }',
        '    }',
        '    if (-not $llamaIndexPython) {',
        '        if ($llamaIndexVenv) { Write-Host "❌ No Python interpreter found in virtual environment: $llamaIndexVenv" -ForegroundColor Red } else { Write-Host "❌ Python 3.10+ is required for the LlamaIndex collector." -ForegroundColor Red }',
        '    } else {',
        '        $llamaIndexNonce = [Guid]::NewGuid().ToString("N")',
        '        $llamaIndexArchive = Join-Path ([System.IO.Path]::GetTempPath()) "agent-insight-llamaindex-$llamaIndexNonce.zip"',
        '        $llamaIndexPackageUrl = "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/llamaindex-collector"',
        '        $llamaIndexRoot = Join-Path $env:AGENT_INSIGHT_HOME "collectors\\llamaindex"',
        '        $llamaIndexSourceDir = Join-Path $llamaIndexRoot "current"',
        '        $llamaIndexStaging = Join-Path $llamaIndexRoot ".install-$llamaIndexNonce"',
        '        $llamaIndexBackup = Join-Path $llamaIndexRoot ".previous-$llamaIndexNonce"',
        '        try {',
        '            & $llamaIndexPython -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"',
        '            if ($LASTEXITCODE -ne 0) { throw "$llamaIndexPython must be Python 3.10 or newer" }',
        '            Write-Host "🐍 LlamaIndex Python ($llamaIndexPythonMode): $llamaIndexPython"',
        '            & $llamaIndexPython -c "import llama_index.core" 2>$null',
        '            if ($LASTEXITCODE -ne 0) { Write-Host "ℹ️  LlamaIndex is not installed in $llamaIndexPython; deployment will continue. Activate the observed project environment before running the Agent." }',
        '            & $llamaIndexPython -m pip install --disable-pip-version-check "llama-index-observability-otel==0.6.4"',
        '            if ($LASTEXITCODE -ne 0) { throw "unable to install llama-index-observability-otel 0.6.4" }',
        '            New-Item -ItemType Directory -Path $llamaIndexRoot, $llamaIndexStaging -Force | Out-Null',
        '            Invoke-WebRequest -Uri $llamaIndexPackageUrl -OutFile $llamaIndexArchive',
        '            & $llamaIndexPython -m zipfile -e $llamaIndexArchive $llamaIndexStaging',
        '            if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $llamaIndexStaging "agent_insight_llamaindex\\__init__.py"))) { throw "downloaded collector archive is invalid" }',
        '            if (Test-Path -LiteralPath $llamaIndexSourceDir) { Move-Item -LiteralPath $llamaIndexSourceDir -Destination $llamaIndexBackup }',
        '            Move-Item -LiteralPath $llamaIndexStaging -Destination $llamaIndexSourceDir',
        '            Remove-Item -LiteralPath $llamaIndexBackup -Recurse -Force -ErrorAction SilentlyContinue',
        '            $LLAMAINDEX_READY = $true',
        '            Write-Host "✅ LlamaIndex Trace Collector deployed at $llamaIndexSourceDir"',
        '        } catch {',
        '            if (-not (Test-Path -LiteralPath $llamaIndexSourceDir) -and (Test-Path -LiteralPath $llamaIndexBackup)) { Move-Item -LiteralPath $llamaIndexBackup -Destination $llamaIndexSourceDir }',
        '            Write-Host "❌ Unable to deploy the LlamaIndex collector: $($_.Exception.Message)" -ForegroundColor Red',
        '        } finally {',
        '            Remove-Item -LiteralPath $llamaIndexArchive -Force -ErrorAction SilentlyContinue',
        '            Remove-Item -LiteralPath $llamaIndexStaging -Recurse -Force -ErrorAction SilentlyContinue',
        '            if ($LLAMAINDEX_READY) { Remove-Item -LiteralPath $llamaIndexBackup -Recurse -Force -ErrorAction SilentlyContinue }',
        '        }',
        '        if ($LLAMAINDEX_READY) {',
        '            $llamaIndexEnvPath = Join-Path $env:AGENT_INSIGHT_HOME "llamaindex_env.ps1"',
        '            $llamaIndexEnvScript = @\'',
        '$env:AGENT_INSIGHT_HOME = $PSScriptRoot',
        '$llamaIndexCollectorDir = Join-Path $env:AGENT_INSIGHT_HOME "collectors\\llamaindex\\current"',
        'if ($env:PYTHONPATH) {',
        '  $llamaIndexPaths = $env:PYTHONPATH -split [IO.Path]::PathSeparator',
        '  if ($llamaIndexPaths -notcontains $llamaIndexCollectorDir) { $env:PYTHONPATH = "$llamaIndexCollectorDir$([IO.Path]::PathSeparator)$env:PYTHONPATH" }',
        '} else { $env:PYTHONPATH = $llamaIndexCollectorDir }',
        '\'@',
        '            $llamaIndexPythonLiteral = $llamaIndexPython.Replace(([string][char]39), [string]::Concat([char]39, [char]39))',
        '            $llamaIndexEnvScript += [Environment]::NewLine + "`$env:AGENT_INSIGHT_LLAMAINDEX_PYTHON = \'$llamaIndexPythonLiteral\'"',
        '            if ($llamaIndexVenv) {',
        '                $llamaIndexVenvLiteral = $llamaIndexVenv.Replace(([string][char]39), [string]::Concat([char]39, [char]39))',
        '                $llamaIndexEnvScript += [Environment]::NewLine + "`$env:AGENT_INSIGHT_LLAMAINDEX_VENV = \'$llamaIndexVenvLiteral\'"',
        '            }',
        '            if (-not $llamaIndexVenv) { $llamaIndexEnvScript += [Environment]::NewLine + \'Remove-Item Env:AGENT_INSIGHT_LLAMAINDEX_VENV -ErrorAction SilentlyContinue\' }',
        '            Set-Content -Path $llamaIndexEnvPath -Value $llamaIndexEnvScript -Encoding UTF8',
        '            if (-not (Test-Path $PROFILE)) { New-Item -ItemType File -Path $PROFILE -Force | Out-Null }',
        '            if (-not ((Get-Content $PROFILE -Raw) -match "llamaindex_env.ps1")) { Add-Content -Path $PROFILE -Value ". `"$llamaIndexEnvPath`"" }',
        '            . $llamaIndexEnvPath',
        '            $llamaIndexUninstallPath = Join-Path $env:AGENT_INSIGHT_HOME "uninstall_llamaindex_collector.ps1"',
        '            $llamaIndexUninstallScript = @\'',
        'param([switch]$Purge)',
        '$env:AGENT_INSIGHT_HOME = $PSScriptRoot',
        '$agentInsightHome = $env:AGENT_INSIGHT_HOME',
        'if ($Purge) {',
        '  Remove-Item -LiteralPath (Join-Path $agentInsightHome "otel_data\\llamaindex") -Recurse -Force -ErrorAction SilentlyContinue',
        '  Remove-Item -LiteralPath (Join-Path $agentInsightHome "llamaindex.json"), (Join-Path $agentInsightHome "llamaindex.env") -Force -ErrorAction SilentlyContinue',
        '}',
        'Remove-Item -LiteralPath (Join-Path $agentInsightHome "collectors\\llamaindex") -Recurse -Force -ErrorAction SilentlyContinue',
        'Remove-Item -LiteralPath (Join-Path $agentInsightHome "llamaindex_env.ps1") -Force -ErrorAction SilentlyContinue',
        'if (Test-Path $PROFILE) {',
        '  @(Get-Content $PROFILE | Where-Object { $_ -notmatch "llamaindex_env\\.ps1" }) | Set-Content $PROFILE',
        '}',
        'Write-Host "LlamaIndex collector removed. Restart running Python processes to unload existing handlers."',
        'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
        '\'@',
        '            Set-Content -Path $llamaIndexUninstallPath -Value $llamaIndexUninstallScript -Encoding UTF8',
        '        }',
        '    }',
        '}',
        '',
        'if ($INSTALL_QODER) {',
        '    Write-Host "Downloading Agent Insight Qoder CN collectors..."',
        '    $qoderDistDir = Join-Path $skillInsightDir "qoder-distribution"',
        '    New-Item -ItemType Directory -Path $qoderDistDir -Force | Out-Null',
        '    foreach ($component in @("qoder_setup.mjs", "qoder_token_usage_env.mjs", "qoder_trace_collector.mjs", "qoder_uploader_client.mjs", "qoder_work_setup.mjs")) {',
        '        Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup?component=$component" -OutFile (Join-Path $qoderDistDir $component)',
        '    }',
        '}',
        '',
        'if ($INSTALL_TRAE) {',
        '    Write-Host "Installing Trae IDE collector..."',
        '    $tmpVsix = Join-Path $env:TEMP "trae-collector.vsix"',
        '    Write-Host "  Step 1: Downloading VSIX..."',
        '    (New-Object System.Net.WebClient).DownloadFile("$AGENT_INSIGHT_BASE_URL/api/setup/trae", $tmpVsix)',
        '',
        '    $installed = $false',
        '    # Try TRAE CLI first (check PATH + common install locations)',
        '    $traeCli = Get-Command trae-cn -ErrorAction SilentlyContinue',
        '    if (-not $traeCli) {',
        '        $traeDirs = @("$env:LOCALAPPDATA\\Programs\\trae-cn", "$env:APPDATA\\trae-cn")',
        '        foreach ($d in $traeDirs) {',
        '            $bin = Join-Path $d "bin\\trae-cn.cmd"',
        '            if (Test-Path $bin) { $traeCli = $bin; break }',
        '        }',
        '    }',
        '    if (-not $traeCli) { $traeCli = Get-Command trae -ErrorAction SilentlyContinue }',
        '    if ($traeCli) {',
        '        Write-Host "  Step 2: Installing via CLI..."',
        '        & $traeCli --install-extension $tmpVsix --force',
        '        if ($LASTEXITCODE -eq 0) { $installed = $true }',
        '    }',
        '',
        '    if (-not $installed) {',
        '        Write-Host "  Step 2: No CLI found, deploying to filesystem..."',
        '        $traeRoot = $null',
        '        foreach ($d in @("$env:USERPROFILE\\.trae-cn", "$env:USERPROFILE\\.trae-cn-server")) {',
        '            if (Test-Path $d) { $traeRoot = $d; break }',
        '        }',
        '        if (-not $traeRoot) { $traeRoot = "$env:USERPROFILE\\.trae-cn-server" }',
        '',
        '        $extDir = Join-Path $traeRoot "extensions"',
        '        $extName = "agent-insight.agent-insight-trae-collector-0.1.0"',
        '        $target = Join-Path $extDir $extName',
        '',
        '        Write-Host "  Step 3: Extracting VSIX to $target..."',
        '        if (Test-Path $target) { Remove-Item $target -Recurse -Force }',
        '        Add-Type -AssemblyName System.IO.Compression.FileSystem',
        '        [System.IO.Compression.ZipFile]::ExtractToDirectory($tmpVsix, $target)',
        '        # Move files from extension/ subdirectory to root',
        '        $extSubDir = Join-Path $target "extension"',
        '        if (Test-Path $extSubDir) {',
        '            Get-ChildItem $extSubDir | Copy-Item -Destination $target -Recurse -Force',
        '            Remove-Item $extSubDir -Recurse -Force',
        '            Remove-Item (Join-Path $target "extension.vsixmanifest") -Force -ErrorAction SilentlyContinue',
        '            Remove-Item (Join-Path $target "[Content_Types].xml") -Force -ErrorAction SilentlyContinue',
        '        }',
        '',
        '        Write-Host "  Step 4: Registering extension..."',
        '        $extJson = Join-Path $extDir "extensions.json"',
        '        $extId = "agent-insight.agent-insight-trae-collector"',
        '        $ts = [int64]((Get-Date).ToUniversalTime() - (Get-Date "1970-01-01")).TotalMilliseconds',
        '        $normalizedTarget = $target -replace \'\\\\\', \'/\'',
        '        $nodeScript = @\'',
        'const fs = require("fs");',
        'const extJson = process.argv[2];',
        'const fsPath = process.argv[3];',
        'const normPath = process.argv[4];',
        'const extName = process.argv[5];',
        'const extId = process.argv[6];',
        'const ts = parseInt(process.argv[7], 10);',
        'const newEntry = {',
        '    identifier: { id: extId },',
        '    version: "0.1.0",',
        '    location: { "$mid": 1, fsPath: fsPath, path: normPath, scheme: "file" },',
        '    relativeLocation: extName,',
        '    metadata: { isMachineScoped: true, installedTimestamp: ts, pinned: true, source: "vsix" }',
        '};',
        'let raw = "";',
        'if (fs.existsSync(extJson)) {',
        '    let buf = fs.readFileSync(extJson);',
        '    if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) { buf = buf.slice(3); }',
        '    raw = buf.toString("utf8").trim();',
        '}',
        'if (!raw) {',
        '    fs.writeFileSync(extJson, JSON.stringify([newEntry], null, 2));',
        '    console.log("Created new extensions.json");',
        '} else {',
        '    try {',
        '        let data = JSON.parse(raw);',
        '        let exts = Array.isArray(data) ? data : (data && Array.isArray(data.value) ? data.value : [data]);',
        '        exts = exts.filter(e => e && e.identifier && e.identifier.id !== extId);',
        '        exts.push(newEntry);',
        '        fs.writeFileSync(extJson, JSON.stringify(exts, null, 2));',
        '        console.log("Extension registered successfully, total:", exts.length);',
        '    } catch (e) {',
        '        console.error("JSON parse failed, using string append:", e.message);',
        '        if (raw.startsWith("[") && raw.endsWith("]")) {',
        '            const insertPos = raw.lastIndexOf("]");',
        '            const before = raw.slice(0, insertPos).trimEnd();',
        '            const sep = before.length > 0 && before.endsWith("}") ? ",\\n" : "";',
        '            const newContent = before + sep + JSON.stringify(newEntry, null, 2) + "\\n" + raw.slice(insertPos);',
        '            fs.writeFileSync(extJson, newContent);',
        '            console.log("Appended via string mode");',
        '        } else {',
        '            fs.writeFileSync(extJson, JSON.stringify([newEntry], null, 2));',
        '            console.log("Recreated extensions.json");',
        '        }',
        '    }',
        '}',
        '\'@',
        '        $nodeScriptPath = Join-Path $env:TEMP "register-trae-ext.js"',
        '        Set-Content -Path $nodeScriptPath -Value $nodeScript -Encoding UTF8',
        '        node $nodeScriptPath $extJson $target $normalizedTarget $extName $extId $ts',
        '        Remove-Item $nodeScriptPath -Force -ErrorAction SilentlyContinue',
        '        $installed = $true',
        '    }',
        '',
        '    Remove-Item $tmpVsix -Force -ErrorAction SilentlyContinue',
        '',
        '    Write-Host "  Step 5: Deploying Hook scripts..."',
        '    $setupScript = Join-Path $target "setup.ps1"',
        '    if (Test-Path $setupScript) {',
        '        powershell -ExecutionPolicy Bypass -File $setupScript',
        '    } else {',
        '        Write-Host "  [WARN] setup.ps1 not found"',
        '    }',
        '',
        '    Write-Host "  [OK] Trae IDE collector installed"',
        '    Write-Host "  [NOTE] Restart TRAE IDE to activate"',
        '}',
        '',
        'if ($INSTALL_QWENCODE) {',
        '    Write-Host "⏬ Installing Qwen Code Trace Collector from local npm package..."',
        '    $qwenPackageRoot = node -p "require(\'path\').dirname(require.resolve(\'agent-insight/package.json\'))"',
        '    node (Join-Path $qwenPackageRoot "scripts\\qwencode-collector\\install.mjs")',
        '}',
        '',
        '# 4. Configure ~/.agent-insight/.env (Auto mode - no interaction)',
        '$AGENT_INSIGHT_CONFIG_FILE = Join-Path $skillInsightDir ".env"',
        '',
        '# Per-account isolation: namespace opencode spool/checkpoint by API-key hash.',
        '$EXISTING_KEY = ""',
        '$EXISTING_UPLOAD_SINCE_MS = ""',
        'if (Test-Path $AGENT_INSIGHT_CONFIG_FILE) {',
        '    $prevContent = Get-Content $AGENT_INSIGHT_CONFIG_FILE',
        '    $kl = ($prevContent | Where-Object { $_ -match "^AGENT_INSIGHT_API_KEY=" } | Select-Object -First 1)',
        '    if ($kl) { $EXISTING_KEY = ($kl -split "=", 2)[1] }',
        '    $sl = ($prevContent | Where-Object { $_ -match "^AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=" } | Select-Object -First 1)',
        '    if ($sl) { $EXISTING_UPLOAD_SINCE_MS = ($sl -split "=", 2)[1] }',
        '}',
        '$CLIENT_KEY_HASH = ([System.BitConverter]::ToString(([System.Security.Cryptography.SHA256]::Create()).ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$AGENT_INSIGHT_API_KEY))) -replace \'-\',\'\').ToLower().Substring(0,16)',
        '$NOW_MS = [string][long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())',
        'if ($EXISTING_UPLOAD_SINCE_MS -and ($AGENT_INSIGHT_API_KEY -eq $EXISTING_KEY)) { $UPLOAD_SINCE_MS = $EXISTING_UPLOAD_SINCE_MS } else { $UPLOAD_SINCE_MS = $NOW_MS }',
        '',
        'Write-Host "⚙️  Updating configuration..."',
        'if (Test-Path $AGENT_INSIGHT_CONFIG_FILE) {',
        '    $existingContent = Get-Content $AGENT_INSIGHT_CONFIG_FILE',
        '    $existingShow = ($existingContent | Where-Object { $_ -match "^AGENT_INSIGHT_SHOW_TASK_STATS=" } | Select-Object -First 1)',
        '    $showValue = "true"',
        '    if ($existingShow) { $showValue = ($existingShow -split "=", 2)[1] }',
        '    $filteredContent = $existingContent | Where-Object { $_ -notmatch "^AGENT_INSIGHT_HOST=" -and $_ -notmatch "^AGENT_INSIGHT_API_KEY=" -and $_ -notmatch "^AGENT_INSIGHT_SHOW_TASK_STATS=" -and $_ -notmatch "^AGENT_INSIGHT_RETENTION_DAYS=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_OTEL_ENABLE=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_SPOOL_DIR=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_UPLOADER=" -and $_ -notmatch "^AGENT_INSIGHT_CLAUDE_OTEL_SPOOL_DIR=" -and $_ -notmatch "^AGENT_INSIGHT_CODEAGENT_OTEL_SPOOL_DIR=" -and $_ -notmatch "^AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES=" -and $_ -notmatch "^AGENT_INSIGHT_MAX_TOOL_IO=" -and $_ -notmatch "^AGENT_INSIGHT_MAX_EVENT_STRING=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_UPLOAD_COOLDOWN_MS=" -and $_ -notmatch "^AGENT_INSIGHT_CLIENT_KEY_HASH=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_CHECKPOINT=" -and $_ -notmatch "^AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=" }',
        '    Set-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value $filteredContent',
        '} else {',
        '    $envLines = @()',
        '    $showValue = "true"',
        '}',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_HOST=$AGENT_INSIGHT_HOST"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_API_KEY=$AGENT_INSIGHT_API_KEY"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_SHOW_TASK_STATS=$showValue"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_RETENTION_DAYS=10"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_OTEL_ENABLE=true"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_CLIENT_KEY_HASH=$CLIENT_KEY_HASH"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_SPOOL_DIR=$skillInsightDir\\otel_data\\opencode\\$CLIENT_KEY_HASH"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_CHECKPOINT=$skillInsightDir\\opencode_uploader_checkpoint_$CLIENT_KEY_HASH.json"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_UPLOAD_SINCE_MS=$UPLOAD_SINCE_MS"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_UPLOADER=$skillInsightDir\\opencode_uploader_client.js"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_CLAUDE_OTEL_SPOOL_DIR=$skillInsightDir\\otel_data\\claude"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES=file:$skillInsightDir\\claude_raw_bodies"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_CODEAGENT_OTEL_SPOOL_DIR=$skillInsightDir\\otel_data\\codeagent"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_MAX_TOOL_IO=4000"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_MAX_EVENT_STRING=20000"',
        'Add-Content -Encoding UTF8 -Path $AGENT_INSIGHT_CONFIG_FILE -Value "AGENT_INSIGHT_OPENCODE_UPLOAD_COOLDOWN_MS=15000"',
        'Write-Host "✅ Configuration updated at $AGENT_INSIGHT_CONFIG_FILE"',
        'Write-Host "   AGENT_INSIGHT_HOST=$AGENT_INSIGHT_HOST"',
        'Write-Host "   AGENT_INSIGHT_API_KEY=********"',
        '',
        'if ($INSTALL_CODEX) {',
        '    Write-Host "⏬ Installing Codex collector..."',
        '    $env:AGENT_INSIGHT_API_KEY = $AGENT_INSIGHT_API_KEY',
        '    $env:AGENT_INSIGHT_BASE_URL = $AGENT_INSIGHT_BASE_URL',
        '    $codexInstaller = Join-Path ([IO.Path]::GetTempPath()) ("agent-insight-codex-" + [guid]::NewGuid().ToString("N") + ".ps1")',
        '    try {',
        '        Invoke-WebRequest -UseBasicParsing -Headers @{ "x-platform" = "windows" } -Uri "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/codex" -OutFile $codexInstaller',
        '        & $codexInstaller',
        '        if ($LASTEXITCODE -ne 0) { throw "Codex collector installer failed with exit code $LASTEXITCODE." }',
        '        $CODEX_SETUP_OK = $true',
        '    } finally {',
        '        Remove-Item -LiteralPath $codexInstaller -Force -ErrorAction SilentlyContinue',
        '    }',
        '}',
        '',
        'if ($INSTALL_QWENPAW) {',
        '    Write-Host "⏬ Installing QwenPaw AgentInsight collector..."',
        '    $qwenpawPython = (Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1).Source',
        '    if (-not $qwenpawPython) { throw "Python 3.11+ is required for the QwenPaw collector." }',
        '    & $qwenpawPython -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)"',
        '    if ($LASTEXITCODE -ne 0) { throw "$qwenpawPython must be Python 3.11 or newer." }',
        '    $qwenpawRoot = Join-Path $env:AGENT_INSIGHT_HOME "collectors\\qwenpaw"',
        '    $qwenpawArchive = Join-Path $qwenpawRoot "agent-insight-qwenpaw.zip"',
        '    $qwenpawSourceDir = Join-Path $qwenpawRoot "current"',
        '    Remove-Item $qwenpawSourceDir -Recurse -Force -ErrorAction SilentlyContinue',
        '    New-Item -ItemType Directory -Path $qwenpawRoot, $qwenpawSourceDir -Force | Out-Null',
        '    Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qwenpaw-collector" -OutFile $qwenpawArchive',
        '    & $qwenpawPython -m zipfile -e $qwenpawArchive $qwenpawSourceDir',
        '    & $qwenpawPython -m pip install --disable-pip-version-check --upgrade $qwenpawSourceDir',
        '    if ($LASTEXITCODE -ne 0) { throw "Unable to install the QwenPaw collector package." }',
        '    & $qwenpawPython -m qwenpaw_insight.cli install --host $AGENT_INSIGHT_HOST --api-key $AGENT_INSIGHT_API_KEY',
        '    if ($LASTEXITCODE -ne 0) { throw "Unable to configure the QwenPaw collector plugin." }',
        '    Write-Host "QwenPaw collector installed (source: $qwenpawSourceDir, spool: $env:AGENT_INSIGHT_HOME\\otel_data\\qwenpaw)"',
        '    Write-Host "   Restart QwenPaw; the plugin is loaded by QwenPaw hooks."',
        '}',
        '',
        'if ($LLAMAINDEX_READY) {',
        '    $env:AGENT_INSIGHT_API_KEY = $AGENT_INSIGHT_API_KEY',
        '    & $llamaIndexPython -m agent_insight_llamaindex.cli configure --endpoint $AGENT_INSIGHT_HOST',
        '    if ($LASTEXITCODE -ne 0) {',
        '        Write-Host "❌ Unable to configure the LlamaIndex collector." -ForegroundColor Red',
        '        $LLAMAINDEX_READY = $false',
        '    }',
        '}',
        '',
        '# 6.3 Install Pi Agent collector',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)pi-agent(,|$)") {',
        '    Write-Host "⏬ Installing Pi Agent collector..."',
        '    $env:AGENT_INSIGHT_API_KEY = $AGENT_INSIGHT_API_KEY',
        '    $env:AGENT_INSIGHT_BASE_URL = $AGENT_INSIGHT_BASE_URL',
        '    $piInstaller = Join-Path ([IO.Path]::GetTempPath()) ("agent-insight-pi-agent-" + [guid]::NewGuid().ToString("N") + ".ps1")',
        '    try {',
        '        Invoke-WebRequest -UseBasicParsing -Headers @{ "x-platform" = "windows" } -Uri "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/pi-agent" -OutFile $piInstaller',
        '        & $piInstaller',
        '        if ($LASTEXITCODE -ne 0) { throw "Pi Agent collector installer failed with exit code $LASTEXITCODE." }',
        '        $PI_AGENT_SETUP_OK = $true',
        '    } catch {',
        '        Write-Error "Pi / Goal Plus collector installation failed: $_"',
        '        exit 1',
        '    } finally {',
        '        Remove-Item -LiteralPath $piInstaller -Force -ErrorAction SilentlyContinue',
        '    }',
        '}',
        '',
        '# 6.30 MCTS xGovernor transparent proxy requires Linux/macOS',
        'if ($INSTALL_MCTS_XGOVERNOR) {',
        '    Write-Warning "MCTS xGovernor transparent proxy currently requires Linux or macOS. Run the generated shell installer inside WSL on Windows."',
        '}',
        '',
        '# 6.31 Install Agent Insight Goal Plus worker and relationship collector',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") {',
        '    Write-Host "⏬ Installing Agent Insight Goal Plus worker and relationship collector..."',
        '    $env:AGENT_INSIGHT_API_KEY = $AGENT_INSIGHT_API_KEY',
        '    $env:AGENT_INSIGHT_BASE_URL = $AGENT_INSIGHT_BASE_URL',
        '    $env:AGENT_INSIGHT_GOAL_PLUS_HOSTS = $GOAL_PLUS_HOSTS',
        '    $goalPlusInstaller = Join-Path ([IO.Path]::GetTempPath()) ("agent-insight-goal-plus-" + [guid]::NewGuid().ToString("N") + ".ps1")',
        '    try {',
        '        Invoke-WebRequest -UseBasicParsing -Headers @{ "x-platform" = "windows" } -Uri "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/goal-plus" -OutFile $goalPlusInstaller',
        '        & $goalPlusInstaller',
        '        if ($LASTEXITCODE -eq 0) {',
        '            $GOAL_PLUS_SETUP_OK = $true',
        '        } else {',
        '            Write-Host "Warning: Goal Plus worker and relationship collection is unavailable; the installed Pi main Trace collector was left unchanged."',
        '        }',
        '    } catch {',
        '        Write-Host "Warning: Goal Plus worker and relationship collection is unavailable; the installed Pi main Trace collector was left unchanged."',
        '    } finally {',
        '        Remove-Item -LiteralPath $goalPlusInstaller -Force -ErrorAction SilentlyContinue',
        '    }',
        '}',
        'if ($GOAL_PLUS_SETUP_OK -and $GOAL_PLUS_HOSTS) {',
        '    $goalPlusSourcePath = $null',
        '    $childSource = Join-Path $SETUP_WORKING_DIR ".gp"',
        '    if (Test-Path -LiteralPath $childSource -PathType Container) { $goalPlusSourcePath = $childSource }',
        '    if ((Split-Path -Leaf $SETUP_WORKING_DIR) -eq ".gp") { $goalPlusSourcePath = $SETUP_WORKING_DIR }',
        '    if ($goalPlusSourcePath) {',
        '        Write-Host "🔗 Attaching Goal Plus workspace: $goalPlusSourcePath"',
        '        $goalPlusCommand = Join-Path $env:AGENT_INSIGHT_HOME "collectors\\goal-plus\\goal-plus-collector.cjs"',
        '        & node $goalPlusCommand attach $goalPlusSourcePath',
        '        if ($LASTEXITCODE -eq 0) { & node $goalPlusCommand scan }',
        '        if ($LASTEXITCODE -eq 0) { & node $goalPlusCommand start }',
        '        if ($LASTEXITCODE -eq 0) {',
        '            $GOAL_PLUS_SOURCE_OK = $true',
        '        } else {',
        '            Write-Host "Warning: Goal Plus worker and relationship setup failed; native Pi main Trace collection is unchanged."',
        '        }',
        '    } else {',
        '        Write-Host "ℹ️  No .gp found under the setup working directory. Main native Trace remains available; attach the current Goal Plus .gp to collect worker traces and relationships."',
        '    }',
        '}',
        '',
        '# 6.34 Agent RAS (Windows host): inproc requires Linux/macOS; use WSL on Windows',
        'if ($INSTALL_OPENCODE -or $INSTALL_HERMES -or $INSTALL_OPENCLAW -or $INSTALL_XIAOO) {',
        '    Write-Host "🛡️  Agent RAS inproc currently requires Linux/macOS; use WSL on Windows."',
        '    Write-Host "⚠️  Agent RAS [unsupported]: installation skipped; telemetry setup will continue."',
        '}',
        '',
        'if ($INSTALL_DEEPSEEK_HARNESS) {',
        '    Write-Warning "DeepSeek Harness observability is currently supported on macOS/Linux. Use WSL on Windows."',
        '}',
        '',
        '# 6.35 Install Qoder CN product-family collectors',
        'if ($INSTALL_QODER) {',
        '    & node (Join-Path $qoderDistDir "qoder_setup.mjs") install "--host=$AGENT_INSIGHT_HOST" "--api-key=$AGENT_INSIGHT_API_KEY" --scope=user --product=cli --owner=cli',
        '    if ($LASTEXITCODE -eq 0) { & node (Join-Path $qoderDistDir "qoder_setup.mjs") install "--host=$AGENT_INSIGHT_HOST" "--api-key=$AGENT_INSIGHT_API_KEY" --scope=user --product=desktop --owner=desktop }',
        '    if ($LASTEXITCODE -eq 0) { & node (Join-Path $qoderDistDir "qoder_setup.mjs") install "--host=$AGENT_INSIGHT_HOST" "--api-key=$AGENT_INSIGHT_API_KEY" --scope=user --product=jetbrains --owner=jetbrains }',
        '    if ($LASTEXITCODE -eq 0) { & node (Join-Path $qoderDistDir "qoder_work_setup.mjs") install "--host=$AGENT_INSIGHT_HOST" "--api-key=$AGENT_INSIGHT_API_KEY" }',
        '    if ($LASTEXITCODE -eq 0) {',
        '        Write-Host "Qoder CN CLI/Desktop/JetBrains/Work collectors installed."',
        '        Write-Host ""',
        '        $qoderPluginDir = Join-Path $skillInsightDir "packages\\qoder"',
        '        New-Item -ItemType Directory -Path $qoderPluginDir -Force | Out-Null',
        '        function Save-QoderPluginPackage {',
        '            param([string]$Label, [string]$Uri, [string]$TargetPath)',
        '            $tempPath = "$TargetPath.tmp.$PID"',
        '            try {',
        '                Invoke-WebRequest -Uri $Uri -OutFile $tempPath -UseBasicParsing -ErrorAction Stop',
        '                Move-Item -LiteralPath $tempPath -Destination $TargetPath -Force',
        '                Write-Host "  Downloaded ${Label}: $TargetPath"',
        '                return $true',
        '            } catch {',
        '                Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue',
        '                Write-Host "  Warning: $Label could not be downloaded from $Uri"',
        '                return $false',
        '            }',
        '        }',
        '        Write-Host "Downloading Qoder CN plugin packages..."',
        '        $null = Save-QoderPluginPackage "Qoder CN Desktop VSIX" "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qoder-desktop-vsix" (Join-Path $qoderPluginDir "agent-insight-qoder-desktop.vsix")',
        '        $qoderJetBrainsTarget = Join-Path $qoderPluginDir "agent-insight-qoder-jetbrains.zip"',
        '        $qoderJetBrainsDownloaded = Save-QoderPluginPackage "Qoder for JetBrains ZIP" "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/qoder-jetbrains-plugin" $qoderJetBrainsTarget',
        '        if (-not $qoderJetBrainsDownloaded) {',
        '            if ($QODER_JETBRAINS_RELEASE_URL) {',
        '                Write-Host "    Release attachment direct URL: $QODER_JETBRAINS_RELEASE_URL"',
        '                Write-Host "    Retrying from the Release attachment..."',
        '                $qoderJetBrainsDownloaded = Save-QoderPluginPackage "Qoder for JetBrains ZIP (Release)" $QODER_JETBRAINS_RELEASE_URL $qoderJetBrainsTarget',
        '                if (-not $qoderJetBrainsDownloaded) {',
        '                    Write-Host "    Manual download (PowerShell):"',
        '                    Write-Host (\'      Invoke-WebRequest -Uri "\' + $QODER_JETBRAINS_RELEASE_URL + \'" -OutFile "\' + $qoderJetBrainsTarget + \'"\')',
        '                }',
        '            } else {',
        '                Write-Host "    Release attachment direct URL is not configured on the Agent Insight server."',
        '                Write-Host "    Server administrator: set AGENT_INSIGHT_QODER_JETBRAINS_PACKAGE_URL to the trusted Release attachment URL, restart Agent Insight, and rerun setup."',
        '            }',
        '        }',
        '        Write-Host "    Desktop install: Qoder CN Desktop -> Extensions -> ... -> Install from VSIX."',
        '        Write-Host "    JetBrains package path: $qoderJetBrainsTarget"',
        '        Write-Host "    JetBrains install: Settings -> Plugins -> gear icon -> Install Plugin from Disk -> select the ZIP above."',
        '        Write-Host "    Restart the corresponding IDE after installing the downloaded package."',
        '    } else {',
        '        Write-Host "Warning: Qoder CN collector installation did not complete; review the errors above."',
        '    }',
        '}',
        '',
        '# 6.35 Configure Qwen Code native OTLP telemetry after Agent Insight credentials exist',
        'if ($INSTALL_QWENCODE) {',
        '    node (Join-Path $qwenPackageRoot "scripts\\qwencode-collector\\install.mjs")',
        '    Write-Host "✅ Qwen Code native OTLP telemetry configured"',
        '}',
        '',
        '# 6.36 Install WorkBuddy collector (Windows desktop only)',
        'if ($INSTALL_WORKBUDDY) {',
        '    if (-not $AGENT_INSIGHT_API_KEY) {',
        '        Write-Host "Warning: WorkBuddy collector installation requires an API key; configure one and rerun setup."',
        '    } else {',
        '        Write-Host "⏬ Installing WorkBuddy Trace Collector..."',
        '        $wbSrc = Join-Path $env:USERPROFILE ".agent-insight\\workbuddy-collector-source"',
        '        New-Item -ItemType Directory -Path (Join-Path $wbSrc "workbuddy-collector") -Force | Out-Null',
        '        New-Item -ItemType Directory -Path (Join-Path $wbSrc "agent-trace-collectors\\shared") -Force | Out-Null',
        '        $wbBase = "$AGENT_INSIGHT_BASE_URL/api/ingest/setup/workbuddy-collector"',
        '        try {',
        '            Invoke-WebRequest -UseBasicParsing -Uri "$wbBase/workbuddy_setup.mjs" -OutFile (Join-Path $wbSrc "workbuddy_setup.mjs")',
        '            @("collector.mjs", "session-registry.mjs", "mapper.cjs", "sdk-log.cjs") | ForEach-Object {',
        '                Invoke-WebRequest -UseBasicParsing -Uri "$wbBase/$_" -OutFile (Join-Path (Join-Path $wbSrc "workbuddy-collector") $_)',
        '            }',
        '            Invoke-WebRequest -UseBasicParsing -Uri "$wbBase/trace-transport.cjs" -OutFile (Join-Path (Join-Path $wbSrc "agent-trace-collectors\\shared") "trace-transport.cjs")',
        '            & node (Join-Path $wbSrc "workbuddy_setup.mjs") "--host=$AGENT_INSIGHT_HOST" "--token=$AGENT_INSIGHT_API_KEY"',
        '            if ($LASTEXITCODE -ne 0) { Write-Host "⚠️  WorkBuddy collector setup exited with code $LASTEXITCODE (可能未检测到 WorkBuddy；请确认已安装并至少打开过一次)。" }',
        '            else { Write-Host "✅ WorkBuddy collector installed (登录自启动的常驻任务，无需手动启动)。" }',
        '        } catch {',
        '            Write-Host "⚠️  WorkBuddy collector installation failed: $_"',
        '        }',
        '    }',
        '}',
        '',
        '# 6.4 Configure Agent Insight Hermes plugin',
        'if ($INSTALL_HERMES) {',
        '    $hermesHome = if ($env:HERMES_HOME) { $env:HERMES_HOME } else { Join-Path $env:USERPROFILE ".hermes" }',
        '    $hermesPluginDir = Join-Path $hermesHome "plugins\\agent_insight_hermes"',
        '    New-Item -ItemType Directory -Path $hermesPluginDir -Force | Out-Null',
        '    $hermesConfig = @{ host = $AGENT_INSIGHT_HOST.TrimEnd("/"); api_key = $AGENT_INSIGHT_API_KEY; service_name = "hermes"; max_content_chars = 200000; spool_dir = (Join-Path $skillInsightDir "data\\hermes-otel-spool"); log_file = (Join-Path $skillInsightDir "logs\\hermes-plugin.log") } | ConvertTo-Json',
        '    Set-Content -Path (Join-Path $hermesPluginDir "config.json") -Value $hermesConfig -Encoding UTF8',
        '    Write-Host "Agent Insight Hermes config written to $hermesPluginDir\\config.json"',
        '}',
        '',
        '# 6.45 Configure JiuwenSwarm telemetry (workspace config\\.env, read by the extension)',
        'if ($INSTALL_JIUWEN) {',
        '    $jwHome = if ($env:JIUWENSWARM_DATA_DIR) { $env:JIUWENSWARM_DATA_DIR } else { Join-Path $env:USERPROFILE ".jiuwenswarm" }',
        '    $jwEnv = Join-Path $jwHome "config\\.env"',
        '    $jwExtParent = Join-Path $jwHome "extensions"',
        '    $jwOtlpHost = if ($AGENT_INSIGHT_HOST -match "^https?://") { $AGENT_INSIGHT_HOST } else { "http://$AGENT_INSIGHT_HOST" }',
        '    $jwOtlpEndpoint = $jwOtlpHost.TrimEnd("/") + "/api/ingest/otel/v1/traces"',
        '    New-Item -ItemType Directory -Path (Join-Path $jwHome "config") -Force | Out-Null',
        '    New-Item -ItemType File -Path $jwEnv -Force | Out-Null',
        '    $jwPrev = Get-Content $jwEnv',
        '    $prevExtLine = $jwPrev | Select-String \'^EXTENSION_DIRS=\' | Select-Object -First 1',
        '    # 去掉历史值可能带的成对引号（模板默认 EXTENSION_DIRS=""），否则拼出 "";<dir> 会破坏 dotenv 解析',
        '    $prevExtDirs = if ($prevExtLine) { $prevExtLine.Line.Substring(\'EXTENSION_DIRS=\'.Length).Trim(\'"\').Trim("\'") } else { "jiuwenswarm/extensions" }',
        '    if (-not $prevExtDirs) { $prevExtDirs = "jiuwenswarm/extensions" }',
        '    if ($prevExtDirs.Split(";") -notcontains $jwExtParent) { $newExtDirs = "$prevExtDirs;$jwExtParent" } else { $newExtDirs = $prevExtDirs }',
        '    $jwPrev | Where-Object { $_ -notmatch \'^OTEL_ENABLED=\' -and $_ -notmatch \'^AGENT_INSIGHT_OTLP_ENDPOINT=\' -and $_ -notmatch \'^AGENT_INSIGHT_API_KEY=\' -and $_ -notmatch \'^EXTENSION_DIRS=\' } | Set-Content $jwEnv',
        '    Add-Content $jwEnv "OTEL_ENABLED=true"',
        '    Add-Content $jwEnv "AGENT_INSIGHT_OTLP_ENDPOINT=$jwOtlpEndpoint"',
        '    Add-Content $jwEnv "AGENT_INSIGHT_API_KEY=$AGENT_INSIGHT_API_KEY"',
        '    Add-Content $jwEnv "EXTENSION_DIRS=$newExtDirs"',
        '    Write-Host "✅ JiuwenSwarm telemetry configured -> $jwOtlpEndpoint (service=jiuwenswarm)"',
        '}',
        '',
        '# 6. Install Watcher Dependencies (only if OpenClaw watcher is selected)',
        'if ($INSTALL_OPENCLAW) {',
        '    Write-Host ""',
        '    Write-Host "📦 Installing watcher dependencies..."',
        '    if (Get-Command npm -ErrorAction SilentlyContinue) {',
        '        Set-Location $skillInsightDir',
        '        if (-not (Test-Path "package.json")) {',
        '            \'{"name": "skill-insight-watcher", "version": "1.0.0", "type": "module", "dependencies": {}}\' | Out-File -FilePath "package.json" -Encoding utf8',
        '        }',
        '        npm install chokidar --save 2>$null',
        '        Write-Host "✅ Dependencies installed"',
        '    } else {',
        '        Write-Host "⚠️  npm not found. Skipping dependency installation."',
        '    }',
        '}',
        '',
        INFERENCE_PROXY_WINDOWS_SETUP_BLOCK,
        '',
        '# 6.5 Configure Claude Code official OTel logs',
        'if ($INSTALL_CLAUDE) {',
        '    $claudeOtelScript = @\'',
        '$env:AGENT_INSIGHT_HOME = $PSScriptRoot',
        'function Invoke-SkillInsightClaude {',
        '  $envFile = Join-Path $env:AGENT_INSIGHT_HOME ".env"',
        '  if (Test-Path $envFile) {',
        '    Get-Content $envFile | ForEach-Object {',
        '      if ($_ -match "^([^#=]+)=(.*)$") { [Environment]::SetEnvironmentVariable($matches[1], $matches[2], "Process") }',
        '    }',
        '  }',
        '  $siHost = if ($env:AGENT_INSIGHT_HOST) { $env:AGENT_INSIGHT_HOST } else { "127.0.0.1:3000" }',
        '  if ($siHost -notmatch "^https?://") { $siHost = "http://$siHost" }',
        '  $siHost = $siHost.TrimEnd("/")',
        '  $env:CLAUDE_CODE_ENABLE_TELEMETRY = "1"',
        '  $env:OTEL_LOGS_EXPORTER = "otlp"',
        '  if (-not $env:OTEL_METRICS_EXPORTER) { $env:OTEL_METRICS_EXPORTER = "none" }',
        '  $env:OTEL_EXPORTER_OTLP_LOGS_PROTOCOL = "http/json"',
        '  $env:OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = "$siHost/api/ingest/otel/v1/logs"',
        '  $env:OTEL_EXPORTER_OTLP_HEADERS = "x-witty-api-key=$($env:AGENT_INSIGHT_API_KEY)"',
        '  $env:OTEL_LOG_USER_PROMPTS = "1"',
        '  $env:OTEL_LOG_TOOL_DETAILS = "1"',
        '  $env:OTEL_LOG_TOOL_CONTENT = "1"',
        '  $rawBodyDir = Join-Path $env:AGENT_INSIGHT_HOME "claude_raw_bodies"',
        '  New-Item -ItemType Directory -Path $rawBodyDir -Force | Out-Null',
        '  if (-not $env:AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES) { $env:AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES = "file:$rawBodyDir" }',
        '  $env:OTEL_LOG_RAW_API_BODIES = $env:AGENT_INSIGHT_CLAUDE_OTEL_RAW_API_BODIES',
        '  $cmd = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue',
        '  if (-not $cmd) { throw "claude executable not found in PATH" }',
        '  & $cmd.Source @args',
        '}',
        'Set-Alias claude Invoke-SkillInsightClaude',
        '\'@',
        '    $claudeOtelPath = Join-Path $skillInsightDir "claude_otel_env.ps1"',
        '    Set-Content -Path $claudeOtelPath -Value $claudeOtelScript -Encoding UTF8',
        '    $profileDir = Split-Path $PROFILE -Parent',
        '    if ($profileDir) { New-Item -ItemType Directory -Path $profileDir -Force | Out-Null }',
        '    $profileText = if (Test-Path $PROFILE) { Get-Content $PROFILE -Raw } else { "" }',
        '    if (-not $profileText.Contains($claudeOtelPath)) {',
        '        Add-Content -Path $PROFILE -Value ""',
        '        Add-Content -Path $PROFILE -Value "# Skill-Insight Claude Code OTel"',
        '        Add-Content -Path $PROFILE -Value ". `"$claudeOtelPath`""',
        '    }',
        '    Write-Host "✅ Claude Code OTel env installed at $claudeOtelPath"',
        '    Write-Host "   Restart PowerShell or run: . `"$claudeOtelPath`""',
        '    # 上下文补传器:system prompt 与 hook additionalContext 只在客户端本机磁盘上,OTel 事件里没有。',
        '    $claudeContextUploader = Join-Path $skillInsightDir "claude_context_uploader.cjs"',
        '    try {',
        '        Invoke-WebRequest -Uri "$AGENT_INSIGHT_BASE_URL/api/setup/claude-context-uploader" -OutFile $claudeContextUploader',
        '        if (Get-Command node -ErrorAction SilentlyContinue) {',
        '            & node $claudeContextUploader --install-hook',
        '        } else {',
        '            Write-Host "⚠️  未找到 node,跳过 Claude 上下文补传 hook 注册(装好 node 后执行:node `"$claudeContextUploader`" --install-hook)"',
        '        }',
        '    } catch {',
        '        Write-Host "⚠️  下载上下文补传器失败,system prompt / hook 上下文将无法跨机上报"',
        '    }',
        '    Get-Process | Where-Object { $_.CommandLine -like "*claude_watcher_client.ts*" } | Stop-Process -Force -ErrorAction SilentlyContinue',
        '    Remove-Item (Join-Path $skillInsightDir "claude_watcher_client.ts"), (Join-Path $skillInsightDir "start_claude_watcher.ps1"), (Join-Path $skillInsightDir "stop_claude_watcher.ps1"), (Join-Path $skillInsightDir "claude_watcher.pid") -Force -ErrorAction SilentlyContinue',
        '    Write-Host "🧹 Removed legacy Claude session-file watcher if it was installed."',
        '}',
        '',
        ...CODEAGENT_WINDOWS_SETUP_BLOCK.split('\n'),
        '',
        ...ACTRAIL_WINDOWS_SETUP_BLOCK.split('\n'),
        '',
        '# 7. Create Watcher Startup/Stop Scripts',
        '$NEEDS_WATCHER_SCRIPTS = $INSTALL_OPENCLAW',
        '',
        'if ($NEEDS_WATCHER_SCRIPTS) {',
        '    Write-Host ""',
        '    Write-Host "📝 Creating watcher management scripts..."',
        '',
        '    # OpenClaw Watcher Start Script',
        '    if ($INSTALL_OPENCLAW) {',
        '        $startOpenclawScript = @\'',
        '$env:AGENT_INSIGHT_HOME = $PSScriptRoot',
        '# Stop existing watcher if running',
        'Get-Process | Where-Object { $_.CommandLine -like "*openclaw_watcher_client.ts*" } | Stop-Process -Force -ErrorAction SilentlyContinue',
        '',
        '# Start watcher in background',
        '$skillInsightDir = $env:AGENT_INSIGHT_HOME',
        '$logFile = Join-Path $skillInsightDir "logs\\openclaw_watcher.log"',
        '$scriptPath = Join-Path $skillInsightDir "openclaw_watcher_client.ts"',
        '',
        'Start-Process -FilePath "npx" -ArgumentList "-y", "tsx", $scriptPath -NoNewWindow -RedirectStandardOutput $logFile -RedirectStandardError $logFile',
        'Write-Host "OpenClaw watcher started"',
        '\'@',
        '        $startOpenclawPath = Join-Path $skillInsightDir "start_openclaw_watcher.ps1"',
        '        Set-Content -Path $startOpenclawPath -Value $startOpenclawScript -Encoding UTF8',
        '        Write-Host "✅ OpenClaw watcher start script created"',
        '',
        '        # OpenClaw Watcher Stop Script',
        '        $stopOpenclawScript = @\'',
        '$env:AGENT_INSIGHT_HOME = $PSScriptRoot',
        'Write-Host "Stopping OpenClaw watcher..."',
        'Get-Process | Where-Object { $_.CommandLine -like "*openclaw_watcher_client.ts*" } | Stop-Process -Force -ErrorAction SilentlyContinue',
        'Write-Host "OpenClaw watcher stopped"',
        '\'@',
        '        $stopOpenclawPath = Join-Path $skillInsightDir "stop_openclaw_watcher.ps1"',
        '        Set-Content -Path $stopOpenclawPath -Value $stopOpenclawScript -Encoding UTF8',
        '        Write-Host "✅ OpenClaw watcher stop script created"',
        '    }',
        '',
        '    # Combined Start Script',
        '    $startLines = @()',
        '    $startLines += \'Write-Host "Starting Skill-Insight watchers..."\'',
        '    if ($INSTALL_OPENCLAW) {',
        '        $startLines += \'powershell -File "\' + $skillInsightDir + \'\\start_openclaw_watcher.ps1"\'',
        '    }',
        '    $startLines += \'Write-Host "All watchers started!"\'',
        '    $startLines -join [char]10 | Set-Content -Path (Join-Path $skillInsightDir "start_watchers.ps1") -Encoding UTF8',
        '    Write-Host "✅ Combined start script created"',
        '',
        '    # Combined Stop Script',
        '    $stopLines = @()',
        '    $stopLines += \'Write-Host "Stopping Skill-Insight watchers..."\'',
        '    if ($INSTALL_OPENCLAW) {',
        '        $stopLines += \'powershell -File "\' + $skillInsightDir + \'\\stop_openclaw_watcher.ps1"\'',
        '    }',
        '    $stopLines += \'Write-Host "All watchers stopped!"\'',
        '    $stopLines -join [char]10 | Set-Content -Path (Join-Path $skillInsightDir "stop_watchers.ps1") -Encoding UTF8',
        '    Write-Host "✅ Combined stop script created"',
        '}',
        '',
        '# 8. Start Watchers Now',
        'if ($NEEDS_WATCHER_SCRIPTS) {',
        '    Write-Host ""',
        '    Write-Host "🚀 Starting telemetry watchers..."',
        '    if (Get-Command npx -ErrorAction SilentlyContinue) {',
        '        & (Join-Path $skillInsightDir "start_watchers.ps1")',
        '    } else {',
        '        Write-Host "⚠️  Node.js (npx) not found. Skipping watcher startup."',
        '    }',
        '}',
        '',
        '# 10. Final Summary',
        'Write-Host ""',
        '$GOAL_PLUS_TRACE_READY = $true',
        'if ((",$GOAL_PLUS_HOSTS," -match ",pi,") -and -not $PI_AGENT_SETUP_OK) { $GOAL_PLUS_TRACE_READY = $false }',
        'if ($INSTALL_MCTS_XGOVERNOR) {',
        '    Write-Host "❌ Skill-Insight Telemetry: NOT READY (MCTS xGovernor proxy requires Linux/macOS; use WSL)"',
        '} elseif (($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") -and $GOAL_PLUS_HOSTS -and -not $GOAL_PLUS_TRACE_READY) {',
        '    Write-Host "❌ Skill-Insight Telemetry: NOT READY (Goal Plus native Trace collector setup failed)"',
        '} elseif (($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") -and -not $GOAL_PLUS_HOSTS -and -not $GOAL_PLUS_SETUP_OK) {',
        '    Write-Host "⚠️  Skill-Insight Telemetry: PARTIAL"',
        '} else {',
        '    Write-Host "🌟 Skill-Insight Telemetry: READY"',
        '}',
        'Write-Host "------------------------------------------------"',
        'Write-Host "Installed Components:"',
        'if ($INSTALL_OPENCODE) {',
        '    Write-Host "  ✅ OpenCode Plugin: $opencodeConfigDir\\plugins\\Witty-Skill-Insight.ts"',
        '}',
        'if ($INSTALL_CLAUDE) {',
        '    Write-Host "  ✅ Claude Code OTel: ~/.agent-insight/claude_otel_env.ps1"',
        '}',
        'if ($INSTALL_CODEAGENT) {',
        '    Write-Host "  ✅ CodeAgent OTel: ~/.agent-insight/codeagent_otel_env.ps1"',
        '}',
        'if ($INSTALL_HERMES) {',
        '    $summaryHermesHome = if ($env:HERMES_HOME) { $env:HERMES_HOME } else { Join-Path $env:USERPROFILE ".hermes" }',
        '    Write-Host "  ✅ Agent Insight Hermes Plugin: $summaryHermesHome\\plugins\\agent_insight_hermes\\config.json"',
        '}',
        'if ($INSTALL_OPENCLAW) {',
        '    Write-Host "  ✅ OpenClaw Watcher: ~/.agent-insight/openclaw_watcher_client.ts"',
        '}',
        'if ($INSTALL_JIUWEN) { $summaryJwHome = if ($env:JIUWENSWARM_DATA_DIR) { $env:JIUWENSWARM_DATA_DIR } else { Join-Path $env:USERPROFILE ".jiuwenswarm" }; Write-Host "  ✅ JiuwenSwarm Extension: $summaryJwHome\\extensions\\agent-insight-observability (telemetry in config\\.env)" }',
        'if ($LLAMAINDEX_READY) { Write-Host "  ✅ LlamaIndex Trace Collector: $llamaIndexSourceDir" }',
        'if ($INSTALL_TRAE) {',
        '    Write-Host "  [OK] Trae IDE Collector: ~/.trae-cn-server/extensions/agent-insight.agent-insight-trae-collector-0.1.0"',
        '}',
        'if ($INSTALL_ACTRAIL -and $ACTRAIL_SETUP_OK) {',
        '    Write-Host "  ✅ AcTrail otel-http: ~/.agent-insight/actrail/otel-http.config.toml"',
        '}',
        'if ($INSTALL_WORKBUDDY) { Write-Host "  [OK] WorkBuddy Collector: $env:USERPROFILE\\.agent-insight\\packages\\workbuddy (scheduled task: AgentInsight-WorkBuddyCollector)" }',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)pi-agent(,|$)") { Write-Host "  ✅ Pi Agent Collector: $env:AGENT_INSIGHT_HOME\\collectors\\pi-agent" }',
        'if ($INSTALL_MCTS_XGOVERNOR) { Write-Host "  ⚠️  MCTS xGovernor Proxy: install the Linux collector inside WSL" }',
        'if ($GOAL_PLUS_HOSTS -and $GOAL_PLUS_TRACE_READY) { Write-Host "  ✅ Goal Plus native Trace: ready via $GOAL_PLUS_HOSTS" }',
        'if ($GOAL_PLUS_HOSTS -and -not $GOAL_PLUS_TRACE_READY) { Write-Host "  ❌ Goal Plus native Trace: collector setup is not ready" }',
        'if ($GOAL_PLUS_SOURCE_OK) { Write-Host "  ✅ Goal Plus worker relationships: workspace attached; watcher started" }',
        'if ($GOAL_PLUS_SETUP_OK -and -not $GOAL_PLUS_SOURCE_OK) { Write-Host "  ⚠️  Goal Plus worker relationships: collector installed; attach a current .gp workspace" }',
        'if (($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") -and -not $GOAL_PLUS_SETUP_OK) { Write-Host "  ⚠️  Goal Plus worker and relationship collector: not installed" }',
        'if ($AUTO_ADDED_FRAMEWORKS) { Write-Host "  ℹ️  Trace collectors configured for Goal Plus: $AUTO_ADDED_FRAMEWORKS" }',
        'if ($INSTALL_CODEX) { Write-Host "  ✅ Codex Collector: $env:AGENT_INSIGHT_HOME\\collectors\\codex" }',
        'if ($INSTALL_QWENPAW) { Write-Host "  ✅ QwenPaw Collector: bundled hook plugin (spool $env:AGENT_INSIGHT_HOME\\otel_data\\qwenpaw)" }',
        '',
        'if ($NEEDS_WATCHER_SCRIPTS) {',
        '    Write-Host ""',
        '    Write-Host "Watcher Management:"',
        '    Write-Host "  Start all:    ~/.agent-insight/start_watchers.ps1"',
        '    Write-Host "  Stop all:     ~/.agent-insight/stop_watchers.ps1"',
        '    if ($INSTALL_OPENCLAW) {',
        '        Write-Host "  Start OpenClaw: ~/.agent-insight/start_openclaw_watcher.ps1"',
        '        Write-Host "  Stop OpenClaw:  ~/.agent-insight/stop_openclaw_watcher.ps1"',
        '    }',
        '    Write-Host "  Logs:         ~/.agent-insight/logs/"',
        '}',
        '',
        'Write-Host ""',
        'Write-Host "Usage:"',
        'if ($INSTALL_OPENCODE) {',
        '    Write-Host "  1. Run: opencode run \'hello\'"',
        '}',
        'if ($INSTALL_CLAUDE) {',
        '    Write-Host "  2. Restart PowerShell, then run: claude"',
        '}',
        'if ($INSTALL_CODEAGENT) {',
        '    Write-Host "  3. Start a new terminal, then run: codeagent"',
        '}',
        'if ($INSTALL_HERMES) {',
        '    Write-Host "  3. Restart Hermes or start a new Hermes conversation"',
        '}',
        'if ($INSTALL_OPENCLAW) {',
        '    Write-Host "  4. OpenClaw will automatically monitor and upload telemetry"',
        '}',
        'if ($INSTALL_JIUWEN) {',
        '    Write-Host "  5. Restart JiuwenSwarm (agentserver), then start a conversation"',
        '}',
        'if ($LLAMAINDEX_READY) {',
        '    Write-Host "  6. Restart PowerShell, then run: & `"$env:AGENT_INSIGHT_LLAMAINDEX_PYTHON`" -m agent_insight_llamaindex.cli run -- `"$env:AGENT_INSIGHT_LLAMAINDEX_PYTHON`" app.py"',
        '}',
        'if ($INSTALL_ACTRAIL) {',
        '    Write-Host "  7. Run the Unix curl setup inside WSL before using actrailctl launch"',
        '}',
        'if ($INSTALL_CODEX) { Write-Host "  8. Start Codex, run /hooks, and trust the Agent Insight handlers" }',
        'if ($INSTALL_WORKBUDDY) { Write-Host "  9. Open WorkBuddy and start a conversation; traces auto-collect (task: schtasks /query /tn AgentInsight-WorkBuddyCollector)" }',
        'if ($INSTALL_MCTS_XGOVERNOR) { Write-Host "  9. In WSL run: ~/.local/bin/agent-insight-mcts-run --strict -- bash run_union.sh [args...]" }',
        'if ($INSTALL_QWENPAW) { Write-Host "  9. Restart QwenPaw, then run a conversation" }',
        'if (($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") -and $GOAL_PLUS_HOSTS) { Write-Host "  10. Run your existing Goal Plus installation through $GOAL_PLUS_HOSTS as usual; Agent Insight does not install or modify Goal Plus" }',
        'if ($SELECTED_FRAMEWORKS -match "(^|,)goal-plus(,|$)") { Write-Host "      Worker relationship collection: goal-plus-collector attach C:\\absolute\\path\\to\\workspace\\.gp; goal-plus-collector scan; goal-plus-collector start" }',
        'Write-Host "------------------------------------------------"',
    ].join('\n');

    // 加入 UTF-8 BOM (\uFEFF) 以及正确的 Content-Type 防止 PowerShell 中文乱码和解析错误
    return new NextResponse('\uFEFF' + script, {
        headers: {
            'Content-Type': 'application/x-powershell; charset=utf-8',
        },
    });
}
