#!/bin/sh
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

set -eu

case "${1:-opencode}" in
    -h|--help)
        printf '%s\n' '用法：sh ~/.agent-insight/model-proxy.sh [opencode|qoder|opencode,qoder|status] [Qoder 配置参数]'
        printf '%s\n' '在 Agent 项目目录运行；先备份，再启用或同步模型转发。底层需要 Node.js 20 或更高版本。'
        exit 0
        ;;
    opencode|qoder|opencode,qoder|qoder,opencode) ;;
    status)
        if [ "$#" -ne 1 ]; then
            printf '%s\n' 'status does not accept additional arguments.' >&2
            exit 2
        fi
        ;;
    *)
        printf '%s\n' '请选择 opencode、qoder、opencode,qoder 或 status；使用 --help 查看帮助。' >&2
        exit 2
        ;;
esac

proxy_script_dir=${0%/*}
if [ "$proxy_script_dir" = "$0" ]; then proxy_script_dir=.; fi
proxy_script_dir=$(CDPATH= cd "$proxy_script_dir" && pwd -P)
proxy_home=${AGENT_INSIGHT_HOME:-$proxy_script_dir}
proxy_runtime="$proxy_home/inference-runtime"
if [ ! -f "$proxy_home/inference_runtime.mjs" ] && [ ! -f "$proxy_runtime/inference_proxy.mjs" ]; then
    printf '%s\n' '未找到模型转发组件，请先重新执行平台提供的采集安装命令。尚未修改模型配置。' >&2
    exit 1
fi

proxy_node=
if [ -r "$proxy_runtime/node-path" ]; then
    IFS= read -r proxy_node < "$proxy_runtime/node-path" || proxy_node=
fi
proxy_node_available() {
    [ -n "$1" ] && [ -x "$1" ] &&
        "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' >/dev/null 2>&1
}
if ! proxy_node_available "$proxy_node"; then
    proxy_node=$(command -v node || :)
fi
if ! proxy_node_available "$proxy_node"; then
    printf '%s\n' '需要 Node.js 20 或更高版本。安装时的 Node 已不可用，当前 PATH 也未找到兼容版本。请恢复 Node 后重试；尚未修改模型配置。' >&2
    exit 1
fi

if [ "$#" -eq 0 ]; then set -- opencode; fi
proxy_agents=$1
shift
if [ "$proxy_agents" = status ]; then
    if [ -f "$proxy_home/inference_runtime.mjs" ]; then
        exec "$proxy_node" "$proxy_home/inference_runtime.mjs" run "$proxy_home" status
    fi
    exec "$proxy_node" "$proxy_runtime/inference_proxy.mjs" status "$proxy_home"
fi
if [ -f "$proxy_home/inference_runtime.mjs" ]; then
    exec "$proxy_node" "$proxy_home/inference_runtime.mjs" run "$proxy_home" configure "$proxy_agents" "$@"
fi
if [ -e "$proxy_home/inference-runtime.json" ] || [ -L "$proxy_home/inference-runtime.json" ]; then
    printf '%s\n' '运行时清单存在但定位组件缺失，请重新安装模型转发组件。' >&2
    exit 1
fi
exec "$proxy_node" "$proxy_runtime/inference_proxy.mjs" configure "$proxy_home" "$proxy_agents" "$@"
