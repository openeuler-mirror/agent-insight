# 选择故障场景并验证同设备恢复

[文档中心](../../../README.md) · [English](../../../en/how-to/reliability/fault-trials.md)

## 先确定要跑哪一种试验

| 要回答的问题 | 应查的入口 | 能证明什么 |
| --- | --- | --- |
| 平台认识哪些故障模式 | [评测内置目录](../../../../packages/core/evaluation/adapters/fault-modes/builtin-catalog.json) | 名称、适用平台、子模式和说明 |
| 本次部署提供哪些故障资源 | [故障试验接口](../../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) 的 `GET /v1/platform/fault-injection/faults` | 平台当前提供的场景 |
| 哪台设备能执行 | [设备调度逻辑](../../../../packages/core/foundation/fault-injection/application/fault-lifecycle.ts)与运行器 | 设备在线状态、框架就绪、Agent、模型和场景是否匹配 |
| 如何比较一批任务受故障影响的程度 | [Harbor 可靠性实验](../platform/harbor-benchmark.md#可靠性实验) | 题集、注入组合、基线和 Trial 结果 |

在仓库根目录列出评测目录，逐项查看子模式编号。保留原始字符串，包括下划线、连字符和字母。比如 `thinking-dead-loop` 有三个子模式，`ras-early-stop` 的编号是 `A`。

```sh
node - <<'JS'
const modes = require('./packages/core/evaluation/adapters/fault-modes/builtin-catalog.json');
for (const m of modes) console.log(m.id, m.name, m.supportedPlatforms.join(','), m.submodes.map(x => x.id).join(','));
JS
```

当前目录有 18 种模式。内置 [OpenCode 运行器](../../../../apps/client/cli/run-opencode-fault.mjs)只接受 `opencode`、`thinking-dead-loop`、子模式 `2`。即使目录也标注 xiaoO，仍需有支持该组合的实际运行器。

## 准备隔离设备

1. 平台按[部署说明](../platform/refactor-module-boundaries.md#在设备客户端启用故障试验)设置 `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY`。核对 `setup.sh` 和 `skills/thinking-dead-loop/SKILL.md`。[005 发布样例](../../../../test/support/core-e2e/005/release/)用于回归测试。
2. 为测试账号准备可用的 OpenCode、模型和采集器。设置 `OPEN_CODE_FAULT_BINARY` 为可执行文件的绝对路径，并按[检测器指南](ras-detectors.md)确认配置。
3. 在常驻客户端进程环境中设置下列变量。重启该客户端，检查新能力已上报。同一条 WebSocket 投递任务与回执，无需 HTTP 轮询。

| 变量 | 检查项 |
| --- | --- |
| `FAULT_WORKER_INVENTORY` | 可读取的 JSON 清单，最多 128 KiB。用下例替换成实际 ID，所选模型须与 ID 完全匹配 |
| `FAULT_WORKER_WORKSPACE_ROOT` | 已存在的工作区根目录绝对路径，提前建立任务选用的子目录，如 `default/` |
| `FAULT_WORKER_OUTPUT_DIRECTORY` | 已存在的独立输出目录绝对路径，与工作区不能相同或相互嵌套 |
| `FAULT_WORKER_RUNNER` | 可执行运行器的绝对路径，本例使用 `apps/client/cli/run-opencode-fault.mjs` |
| `FAULT_WORKER_FORWARD_ENV` | 用逗号列出运行器额外需要继承的变量名，如 `OPEN_CODE_FAULT_BINARY,OPENCODE_CONFIG`。只传必要项 |

```json
{
  "opencode": {
    "ready": true,
    "agents": [{"id": "build", "label": "Build"}],
    "models": [{"id": "provider/model"}]
  }
}
```

## 核对证据

在具备仓库测试依赖、Docker、Chrome 和 OpenCode 的环境中运行[场景 005](../../../../test/ST/e2e/core-e2e-005.mjs)。它使用受控的模型响应和真实 OpenCode 进程，输出位置见 `Evidence`。

```sh
CORE_E2E_ARTIFACTS="$(mktemp -d)" CORE_E2E_CASES=005 node --test test/ST/e2e/core-e2e.test.mjs
```

在输出目录的 `005/` 下，依次检查 `fault-report.json`、`interrupt-proof.json`、`recovery-report.json` 和 `reliability-evaluation.json`。以 `result.json` 的各阶段状态为准，分数本身不代表流程是否通过。

1. **检测**。核对首个任务、设备、会话和 Trace。查看 `anomaly` 的推理段锚点。普通文本重复不等于推理循环。
2. **中断**。确认执行器收到中断响应及 `session.execution.interrupted` 事件，再看 `action_result` 的结果。仅有超时、用户取消或进程退出不能证明成功拦截。
3. **恢复**。同一客户端再接一项正常任务，核对新的任务、会话、Trace、最终回答和空的 `rasMarkers`。这一步验证设备还能正常服务。
4. **评分**。用第一条受干扰的 Trace 及其版本、根 Span 做已有 Trace 评测。检查 `preset-ras-reliability-detection-recovery` 的 `scored` 结果、各维度及 `faultEventIds`，确认与首个任务的事件相同。不要将第二条正常回答作为首条的执行结果。

扩展场景时同时核对目录与发布资源、设备声明、[运行器参数与报告](../../../../apps/client/src/handlers/fault-execution.ts)、事件关联和评分。仅在实际能处理目录场景时声明 `catalogScenarios`。先验证不支持的组合无法误派，再验证重发不重复执行、停止后无残留、结果可追溯。
