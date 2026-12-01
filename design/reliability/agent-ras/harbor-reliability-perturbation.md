# Harbor 评测链路的可靠性扰动

> 适用范围：`services/harbor/reliability/`，以及 `services/harbor/benchmark.py` 中派题、作答、接收三处接线。
> 当前支持的 Agent：挂载运行的本机 OpenCode v2（`opencode-host.<Agent ID>`）。xiaoO、JiuwenSwarm 待接入。
> 与 FI 的关系：FI 在本机 Worker 上直接拉起宿主；本方案作用于 Harbor Trial，扰动发生在题目沙箱内的 Agent 进程中。两套扰动目录暂不合并。

---

## 1. 问题与目标

Harbor 链路可以评测 Agent 在原始题集上的正确率，但不能回答"API 执行异常或API 返回格式变化时，Agent 还能不能做对"。要回答这个问题，需要在同一题目上对比正常运行和扰动运行，而且必须确认扰动**真的发生了**，并且**模型确实读到了**改动后的内容。否则，扰动没生效的运行会被误算成"很鲁棒"。

| 目标 | 约定 |
|------|------|
| 不改 Harbor | 只使用 Harbor 的公开接口：installed agent 的 `configure`、`exec_as_*`、`upload_*`，以及 `--ak` 参数 |
| 不改 Agent 的安装和运行 | 继承 `OpenCodeMounted`，只扩展 `configure`，并声明一个沙箱插件 |
| 证据严格 | 每次干预都必须有"已施加"和"模型已读到"两条证据，且按精确指纹核对；证据不全的运行不计入鲁棒性 |
| 失败可见 | bridge 连不上 hook 服务时放行调用，并单独记录失败，不伪造证据 |

非目标：平台侧的实验条件维度、结果字段和指标展示（见第 6 节，另立设计）；prompt 类扰动（hook 核心已支持，OpenCode v2 bridge 暂未提供）。

---

## 2. 组成

```text
services/harbor/reliability/
├── __init__.py      条件 → agent-hook/v1 规则；校验派题里的 reliability 请求
├── hook/            hook 服务、规则运行时、扰动目录（只用标准库，上传进题目沙箱运行）
├── opencode/        OpenCode v2 插件 bridge（index.ts）
├── agents.py        ReliableOpenCodeMounted：configure 阶段部署 hook 服务，并声明 bridge 插件
└── evidence.py      单个 Trial 的证据检查与摘要
```

扰动目录有三类，共 16 种可选条件：

- **工具输出结构**：`text-envelope`、`json-space`、`json-order`、`page-frame`、`line-numbers`、`json-field-case`、`json-nested`；
- **工具故障**：`tool-timeout`、`unavailable`、`service-error`、`internal-error`、`connection-reset`、`authorization`；
- **结果异常**：`empty-result`、`invalid-result`、`truncated-result`。

---

## 3. 数据流

```mermaid
sequenceDiagram
    autonumber
    participant P as 平台 dispatch
    participant C as 客户端 benchmark.answer
    participant H as Harbor Trial
    participant S as hook 服务（沙箱内）
    participant O as OpenCode v2 + bridge（沙箱内）
    P->>C: request.json 带 reliability {condition, perturbTools, maxInjections}
    C->>H: harbor run -a reliability.agents:ReliableOpenCodeMounted --ak reliability_condition/rules/agent_timeout_sec
    H->>S: configure：上传 hook/ 与 opencode/，启动 service.py，写发现文件 /tmp/reliability-hook.json
    H->>O: run：用户插件之后加载 /opt/reliability/opencode；清单插件确认它已加载
    O->>S: execute.before → tool.before（error：抛错，工具不执行）
    O->>S: execute.after → tool.after（replace：改写文本结果）
    O->>S: context → model.feedback（发给模型前的每个工具结果，按指纹上报一次）
    S-->>H: agent/hooks.jsonl
    C->>C: submission/reliability/{hooks.jsonl, reliability-hook-settings.json, summary.json}
    C->>P: run.json 增加 reliabilityEvidence
```

---

## 4. OpenCode v2 挂载点

以下挂载点已在 OpenCode 2.2.0 上用探针插件和脚本化模型实测：

| agent-hook/v1 事件 | v2 插件挂载点 | 实测行为 |
|------|------|------|
| `tool.before` → error | `ctx.tool.hook("execute.before")` 中抛错 | 工具不执行，`execute.after` 不触发；模型收到 `{"error":{"type":"unknown","message":…},"content":[]}`，这一轮继续 |
| `tool.after` → replace | `ctx.tool.hook("execute.after")` 中改写 `result.content` | 模型收到的就是替换后的文本；只改写全部为文本的成功结果 |
| `model.feedback` | `ctx.session.hook("context")` | 工具结果以 `{type:"tool-result", id, name, result}` 出现：文本是 `{type:"text", value}`，错误是 `{type:"error", value:{error:{message}}}`。指纹按 `value` 或 `message` 计算，与模型实际收到的一致 |
| `provider.error` / `provider.retry` | `session.hook("http.response")` / `"retry"` | 挂载点存在，**尚未用出错的模型实测** |

只处理主会话，即第一个 `prompt` 事件所在的会话；子 agent 会话不处理。hook 回调是异步的，OpenCode 会等待回调返回后再继续。

---

## 5. 证据与判定

`evidence.check_trial` 只读取 Trial 的输出，不依赖具体 Agent：

- bridge 没有丢失 hook 服务（`reliability-bridge-errors.jsonl` 为空）；
- 第一个事件是 `bridge.ready`，并带有 Agent 进程的 PID；事件序号连续，`run_id` 为本 Trial；
- 每个 `tool.after` 前面都有同一调用的 `tool.before`；
- 正常条件下没有干预；扰动条件下至少有一次干预，且不超过 `max_injections`；
- 每次干预都有一次 `host.applied`，指纹等于注入的消息或替换后的文本；被拒绝的调用没有执行；在 `host.applied` 之后，同一调用有指纹相同的 `model.feedback`。

全部通过时 `strict = true`。平台计算鲁棒性时，只使用 `strict` 的扰动运行。

**替换上限**：OpenCode 会在插件替换之后截断过长的工具结果（实测 OpenCode 2.2.0 为 2000 行或 50 KiB，完整内容另存为文件），超过上限的替换无法原样进入模型请求，最后一条检查必然不通过。hook 运行时因此对替换类扰动设上限：结果超过 1000 行或 32 KiB 时不施加，记一条 `intervention.skipped`（扰动方法、实际行数和字节数、上限），不计入干预次数，扰动顺延到下一次符合条件的调用。上限是平台统一的默认值 `DEFAULT_FEEDBACK_LIMIT`，经 hook 服务配置（`reliability-hook-settings.json` 的 `feedback_limit`）下发，不随 Agent 变化。`check_trial` 接受 `intervention.skipped` 事件；整次运行的调用都超过上限时没有干预，扰动条件按"扰动没有施加"处理。

---

## 6. 平台侧

客户端包中的接线：

- `dispatch` 和 `dispatch-bundle` 接收 `--reliability` 参数，请求原样写入 `request.json`；
- `answer` 改用可靠性 Agent，并带上规则与答题时限；Harbor 照常评分的异常（`has_valid_reward` 为真）也接受；
- 提交物包含 `submission/reliability/`（证据与摘要）和 `submission/agent/`（OpenCode 原始输出 `opencode.txt` 与自身日志 `opencode-server.log`）；`receive` 返回 `reliabilityEvidence`，可靠性请求缺少证据时拒收。

平台侧的数据模型、创建、派题、接收、指标和界面见 [Harbor 可靠性实验（平台侧）](harbor-reliability-platform/)：每个"题 × 条件 × 重复"槽位对应一个 ExperimentCase，Run 保存证据摘要，读取时按 strict 口径计算并展示可靠性指标。

---

## 7. 验收

- `tests/test_harbor_reliability.py`：
  - 请求校验；
  - 作答命令使用可靠性 Agent，并带上规则与答题时限；
  - 不是挂载运行时直接报错；
  - 接收时认可可靠性 Agent；
  - 用真实 OpenCode v2 加脚本化模型跑正常、拒绝、替换三种条件，`check_trial` 全部通过，并核对模型实际读到的内容。这一组需要设置 `INSIGHT_TEST_OPENCODE_V2`，否则跳过。
- 题目沙箱端到端（本地 Docker，`python:3.11-slim-bookworm`，OpenCode 2.2.0 挂载运行）：正常、`tool-timeout`、`text-envelope` 三种条件都得到 reward 1、`strict = true`，清单插件确认 `insight.reliability-hook` 已加载，`receive` 接受了提交。
