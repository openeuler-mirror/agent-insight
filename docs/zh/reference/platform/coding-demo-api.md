---
title: "Coding 示例接口与命令"
description: "/api/demo/coding 的会话、步骤、诊断、对比、清理接口，以及 RUN_DEMO_STEP 命令契约。"
keywords: ["Agent Insight", "Coding 示例", "API", "RUN_DEMO_STEP"]
changefreq: monthly
---

<a id="coding-示例接口与命令"></a>
本页描述 Coding Agent 示例的接口与命令契约。设计背景见 [Coding 示例设计说明](../../explanation/platform/coding-demo.md)。

## 用户接口

除特别说明外，均要求登录用户，并按 `user` 隔离；错误响应为 `{ error: { code, message } }`。

| 方法 | 路径 | 说明 |
|-|-|-|
| `GET` | `/api/demo/coding` | 当前会话、步骤状态、就绪检查与客户端列表 |
| `POST` | `/api/demo/coding/sessions` | 新建会话；可选 `clientId` |
| `GET` | `/api/demo/coding/sessions/:id` | 会话、步骤、Run 与命令状态 |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/run` | 运行/重跑一步，返回 `session`、`run` 或 `fallbackCommand` |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/confirm` | 确认当前步骤并推进 |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/skip` | 跳过当前步骤；只有 `optimize` 可跳过 |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/retry` | 失败重试，语义同 run |
| `POST` | `/api/demo/coding/sessions/:id/diagnose` | 点击后自动启动 AgentDebug 智能诊断；已有报告直接复用并冻结为 DiagnosisRun，否则返回 `mode: "generating"` |
| `GET` | `/api/demo/coding/sessions/:id/diagnose` | 诊断进度轮询；报告就绪即冻结并推进步骤，任务中断则把步骤标为失败 |
| `GET` | `/api/demo/coding/sessions/:id/skills` | 返回初始版本与当前激活版本的 Skill 内容，供优化与总结步骤展示左右分栏差异 |
| `GET` | `/api/demo/coding/downloads/skill` | 下载 Skill：`kind=initial` 返回内置原始版本；`kind=optimized&sessionId=…` 返回该会话当前激活版本；响应为 `SKILL.md` |
| `GET` | `/api/demo/coding/downloads/example` | 下载示例工程 zip：`kind=initial` 为原始版本，`kind=fixed` 为应用参考修复后的版本 |
| `POST` | `/api/demo/coding/sessions/:id/optimize` | 按诊断结论自动发布改进版本并切换激活版本，同时写入持续优化工作台的优化记录；已存在更新版本时不重复发布 |

诊断返回 `mode`：`generating`（后台生成中）、`frozen` / `reused`（已冻结或复用）、`empty`（完成但没有可采纳建议，仍推进步骤）、`failed`（任务中断，可重新诊断）、`idle`（当前没有进行中的诊断）。

`skills` 返回 `{ skillName, initialVersion, currentVersion, optimized, publishedVersion, versions[] }`，每个版本包含 `version`、`label`、`content`（`SKILL.md`）与 `changeLog`。优化接口返回 `{ version, previousVersion, published, skillName, skill, session, sessionId, recordId }`；已经存在比初始版本更新的版本时 `published` 为 `false`，保留用户自己的版本。`sessionId` / `recordId` 指向持续优化工作台里本次优化的工作区会话与优化记录，前端用 `/skills?sessionId=…` 直接打开该记录。
| `GET` | `/api/demo/coding/sessions/:id/suggestions` | 从诊断报告提取 Skill 建议 |
| `GET` | `/api/demo/coding/sessions/:id/compare` | 三方对比；可用 `baselineRunId` / `round1RunId` / `round2RunId` 指定 |
| `POST` | `/api/demo/coding/sessions/:id/reset` | 重置；`deleteTraces: true` 时需同时提交 `confirm: true`（页面用确认弹窗收集用户意图；旧客户端仍可提交 `DELETE DEMO TRACES`） |
| `POST` | `/api/demo/coding/sessions/:id/runs/:runId/report` | 命令行回退回报结果；支持用户会话或设备凭证 |

## 设备接口

| 方法 | 路径 | 说明 |
|-|-|-|
| `GET` | `/api/demo/coding/skills/:name/versions/:version/artifact` | 客户端拉取 Skill 文件；`Authorization: Bearer <deviceCredential>` + `x-agent-insight-client-id` |

- 只允许 `patchCodingAgent`；
- 返回 `{ skillName, version, files: [{ path, content, sha256 }] }`；
- 客户端必须校验 sha256，并把文件写入工作区 `.opencode/skills/patchCodingAgent/`。

## RUN_DEMO_STEP

命令白名单新增 `RUN_DEMO_STEP`。payload 只接受引用与枚举：

```json
{
  "sessionId": "demo_xxx",
  "scenario": "coding",
  "step": "baseline",
  "runId": "run_xxx",
  "skillName": "patchCodingAgent",
  "skillVersion": 1,
  "assetsVersion": "coding-v1"
}
```

| 字段 | 约束 |
|-|-|
| `sessionId` | `^demo_[A-Za-z0-9]+$` |
| `runId` | `^run_[A-Za-z0-9]+$` |
| `scenario` | 固定 `coding` |
| `step` | `baseline` / `round1` / `round2` / `verify` |
| `skillName` | 可选，固定 `patchCodingAgent` |
| `skillVersion` | 可选，非负整数 |
| `assetsVersion` | 可选，固定 `coding-v1` |

任何额外字段直接拒绝；`command/shell/args/cwd/executable/script` 与 `path/url/file/config` 一律禁止。命令状态沿用
`CREATED → SENT → RECEIVED → RUNNING → SUCCEEDED / FAILED / EXPIRED / DELIVERY_FAILED`。

## 统计排除

`/api/fleet/trends`、`/api/fleet/breakdowns`、`/api/fleet/reliability`、`/api/fleet/agent` 与
`/api/observe/task-insight` 默认排除示例数据；传 `includeDemo=1` 时包含。排除按
`DemoRun.taskId` 集合过滤，并保留 `taskId` 为空的历史记录。

## 数据模型

```prisma
model DemoSession {
  id, user, scenario, clientId, status, currentStep, stateJson,
  baselineJson, skillName, createdAt, updatedAt
}

model DemoRun {
  id, sessionId, user, clientId, step, version, skillName, skillVersion,
  taskId, executionId, commandId, status, acceptanceJson,
  errorCode, errorMessage, startedAt, completedAt
}
```

- `stateJson` 保存八步状态机（`idle/running/awaiting_confirmation/done/failed/skipped`），其中 `baseline` 由页面自动运行、不单独展示；
- 优化发布同时写入 `SkillWorkbenchSession` 与 `SkillOptimizationRecord`（`status=published`、`publishedVersion`），使持续优化能展示本次优化记录；
- `DemoRun` 是证据：`taskId` 为 OpenCode 会话 ID，`executionId` 为入库后的 root Execution；
- 两表均为新增，启动时自动同步，不涉及历史数据回填。

## 错误码

| 错误码 | 含义 |
|-|-|
| `DEMO_SESSION_NOT_FOUND` | 会话不存在或不属于当前用户 |
| `DEMO_STEP_OUT_OF_ORDER` | 越级运行/确认 |
| `DEMO_STEP_NOT_AWAITING` | 步骤未完成就确认 |
| `DEMO_STEP_NOT_SKIPPABLE` | 该步骤不允许跳过（只有优化步骤可以跳过） |
| `DEMO_CLIENT_REQUIRED` / `DEMO_CLIENT_NOT_FOUND` | 需要显式选择客户端 |
| `DEMO_CLIENT_OFFLINE` / `DEMO_CLIENT_UNSUPPORTED` | 客户端不可用，可回退命令 |
| `DEMO_OPENCODE_UNAVAILABLE` | 未检测到可用 OpenCode |
| `DEMO_RUN_IN_PROGRESS` | 同一步骤正在执行 |
| `DEMO_TRACE_PENDING` | Trace 尚未入库 |
| `DEMO_DIAGNOSIS_FAILED` | 诊断报告冻结失败 |
| `DEMO_STATE_CORRUPT` | 本地或服务端状态损坏，需要重置 |
| `DEMO_DELETE_CONFIRM_REQUIRED` | 删除 Trace 缺少用户确认（`confirm: true` 或兼容确认短语） |
| `COMMAND_PAYLOAD_FORBIDDEN` | payload 含禁止字段或非法引用 |
