# 开发和发布采集器

[文档中心](../../../README.md) · [English](../../../en/how-to/observability/develop-collector.md)

用户接入先看[框架检查表](collectors.md)。新增采集器需要同时交付**源数据转换、可安装产物、平台解析和用户可见的安装入口**。以下沿 JiuwenSwarm 的路径检查。

## 代码归属

1. 采集代码放在[对应运行时扩展](../../../../extensions/observation/agent-runtimes/jiuwen/)。先保存一份脱敏样本，标出会话、请求、主子 Agent、模型、工具和结束事件。优先保留源时间和委托关系。按 [OTLP 字段](../../reference/otlp-attributes.md)映射，复用现有上报入口。
2. 若来源使用私有语义，在观测模块的适配器转换，例如 [Jiuwen 映射](../../../../packages/core/observation/adapters/jiuwen-otlp.ts)。同一 Agent 的迭代和委托给另一执行主体要分开。过滤纯健康检查时，同时验证混合批次中的正常 Trace 仍保留。
3. 按[单框架构建脚本](../../../../deploy/collectors/build-jiuwen.mjs)准备脚本和资源，经 [registerCollector](../../../../deploy/collectors/register-collector.mjs)登记。在[整包构建入口](../../../../deploy/collectors/build-client-install.mjs)加入构建步骤。`unix` 默认覆盖 Linux 和 macOS，单平台例外显式声明。Windows 脚本单独交付。
4. 核对[安装契约](../../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json)、[个人安装命令组装](../../../../packages/core/foundation/device-management/adapters/personal-installers.ts)和 [Web 客户端](../../../../apps/web/src/lib/api/modules/foundation/device-management/client-install.ts)的框架名、系统和选项联动。`extensions/observation/agent-runtimes/registry.json` 当前为空，不能用它判断安装包是否已上线。

## 检查发布产物

在具备源码构建依赖的仓库根目录运行。输出路径必须不存在或为空。下面同时检查清单引用的脚本和资源，不会安装到当前用户环境。

```sh
set -eu
release=$(mktemp -d)
node deploy/collectors/build-client-install.mjs "$release"
node - "$release" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
for (const item of [...manifest.installers, ...manifest.assets]) {
  const file = path.join(root, item.path);
  if (!fs.statSync(file).isFile() || !fs.statSync(file).size) throw Error(item.path);
}
for (const row of manifest.installers) {
  console.log(row.variant, row.frameworks.join(','), row.platform, row.path);
}
console.log(manifest.installers.length, manifest.assets.length);
JS
```

| 默认构建的 standard 安装脚本 | 系统 |
| --- | --- |
| Codex、JiuwenSwarm、Qoder | Linux、macOS、Windows |
| CodeAgent、DeepSeek Harness、Hermes、MCTS、OpenClaw、Pi Agent、Qwen Code、QwenPaw、Trae、xiaoO | Linux、macOS |
| AcTrail | Linux |
| WorkBuddy | Windows |

表中只列 `manifest.installers` 的标准脚本。OpenCode 由服务组合采集资源和 uploader；Claude Code 和 Dify 另有安装逻辑。LlamaIndex、AutoGen 还需检查 `assets`，LangChain / LangGraph 需要应用代码配置。`ras-client` 是独立变体。不要从此表推断框架原生系统支持、版本兼容或设备下发能力。

## 验收清单

```sh
node --import tsx --test test/UT/core/observation/collector-integration-mock.test.ts test/UT/core/observation/otlp-wire.test.ts test/UT/apps/server/observation/observation-otlp-http.test.ts test/UT/apps/web/foundation/client-install.test.ts
```

- **源数据**。扩展原有 UT，输入脱敏的原始日志或 Hook 事件。断言解析后的身份、父子、时长、输入输出、模型用量、错误和缺字段处理。不能只用预制 Span 覆盖转换后的半段。
- **投递**。模拟中断、离线积压、相同消息重试和乱序。重启采集器后继续同一会话。确认历史未丢、重试未重复计数，新会话不会合入旧 Trace。
- **安装**。用新产物启动平台，从页面复制命令到实际 Agent 账号执行。重装后检查插件只加载一次，常驻设备身份复用。多选时让其中一项失败，确认其他采集器仍可工作。
- **展示**。发两轮请求，中间留出明显等待，至少触发一次工具和子 Agent。等待索引后对照源记录检查列表、详情、耗时筛选和用量。另测一次失败任务。记录框架版本、操作系统和 Trace ID。只有构建或 UT 通过时，保留真机验收项。
