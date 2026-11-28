---
title: "Coding 示例的设计与边界"
description: "执行在哪里发生、Trace 如何关联、demo 数据如何隔离与清理，以及三方对比的口径。"
keywords: ["Agent Insight", "Coding 示例", "Trace 关联", "数据生命周期"]
changefreq: monthly
---

<a id="coding-示例的设计与边界"></a>
本页解释端到端 Coding 示例为什么这样设计。操作步骤见 [教程](../../tutorial/platform/02-coding-demo.md)，接口见 [API 参考](../../reference/platform/coding-demo-api.md)。

## 为什么执行在客户端

示例的目标是让用户看到**自己机器上的 Agent** 如何修复**自己机器上的代码**。因此：

- 平台只负责编排：创建 session/run、下发命令、触发诊断、汇总对比；
- 示例工程、验收脚本与 OpenCode 修复都在常驻客户端的隔离工作区执行；
- 平台不执行用户代码，也不新增通用远程执行能力。

这也决定了安全边界：命令 payload 只允许引用与枚举，工作区、Skill 目录和日志目录都由客户端按固定模板生成。

## 一次运行只产生一条 root Trace

- 一次修复 = 一个 OpenCode 会话 = 一条 root Trace；
- 子 Agent 会被采集为同一棵树里的 `isSubagent=true` 节点，共享 `rootExecutionId`，不单独计数；
- 复现、验收脚本、诊断、Skill 编辑与对比都不经过 Agent，不产生 Trace；
- 同一 `taskId` 重复上报时，只取最新 `timestamp` 的 root。

`DemoRun.taskId` 是关联键。OpenCode 会话 ID 既用于采集侧，也用于平台解析 `executionId`；解析带 `user` 条件，避免跨用户串数据。

Trace 在 OpenCode 会话结束后才上传入库，所以第 1 轮的 Trace 入口在运行完成后出现，示例页面不会展示流式的中间调用。这是现有采集链路的行为，不属于示例的编排范围。

## 诊断为什么自动启动

诊断步骤不要求用户再去诊断页手动点一次：

- 点击 **开始诊断** 时，服务端复用 AgentDebug 的后台任务入口（与观测页 `POST /api/observe/executions/:executionId/agent-debug` 同一套并发占位与缓存逻辑）；
- 已有诊断报告直接复用，否则立即在后台生成；示例页每隔数秒轮询一个只读接口，报告就绪后冻结为 `DiagnosisRun`；
- 服务进程重启会中断后台任务，轮询会把步骤标为失败并允许重新诊断；
- 诊断是「观测 → 诊断 → 优化」闭环的一环，示例不允许跳过；只有优化 Skill 步骤可以跳过。

## 示例数据标签与统计隔离

示例 Trace 需要在列表、详情与统计里体现，但不应改动高频写入的 `Execution` 表：

- 每次修复运行解析出 `executionId` 后，写入一个固定的用户业务标签「示例数据」并绑定到 root Trace；标签只在真实运行后产生，不在注册或启动时批量注入；
- 统计侧不使用标签做过滤，而是按 `DemoRun.taskId` 集合排除，避免标签删除后统计口径漂移；
- 排除查询需要一次有界的 taskId 查询，按 Run 数量可控；`taskId` 为空的执行会保留。

如果后续查询成本被压测证明不可接受，再考虑在 `Execution` 增加可空 demo 标记列；本期不做。

## 数据生命周期

```
DemoSession（一次完整示例）
  ├─ baseline
  ├─ round1 #1 → taskId A
  ├─ round1 #2 → taskId B（重跑）
  ├─ round2 #1 → taskId C
  └─ round2 #2 → taskId D（重跑）
```

- 重跑不覆盖旧 Run；对比默认取每个版本最新一次，历史全部保留。
- 每轮运行前按 Run 记录拉取 Skill 版本，避免重跑混用新旧版本。
- 重置默认保留 Run 与 Trace；删除 Trace 需要二次确认，并按 session 精确级联。
- `TraceThread` 没有现有清理路径，删除后保留，页面会说明。

## 三方对比口径

| 指标 | 来源 |
|-|-|
| 业务症状 | `DemoRun.acceptanceJson.symptomIds` |
| 验收结果 | `acceptance.passed` |
| 新增回归 | 基线通过、本轮失败的断言 |
| 诊断发现 | 最新 `DiagnosisRun.reportJson` 的 findings |
| Token / 成本 / 耗时 | 对应 root `Execution` 的真实值 |
| 无效消耗 | 验收未通过轮次的 token 与成本全额；通过的轮次为 0 |

缺失数据一律显示「—」并给出原因，不用 0 冒充。对比不美化 Agent 行为：一次修好或多次修不好都按实际呈现。

## 第一轮为什么必然修不好

第一轮使用内置的 v1 Skill，它把修复范围写死为「只允许修改 `src/money.js`，只处理折扣金额」：模型会认真执行这条约束，修好金额问题后停止。库存、时区、分页三个根因分别位于其它文件，因此验收仍会失败。

失败来自 Skill 自身的范围缺陷，而不是执行超时或人工中断，所以：

- 每轮都跑到自然结束，`DemoRun` 的结果可复现、可解释；
- 诊断能真实指出「范围过窄、没有读契约、没有跑全量测试」等问题；
- 第二轮换成覆盖全链路的 v2 Skill 后，行为差异有明确因果。

## 优化 Skill 自动化与前后对比

优化步骤不再要求用户去 Skill 工作台手写：

- 服务端按诊断结论直接发布内置改进版本（新建 SkillVersion 并切换 activeVersion），一次进入步骤只发布一次；
- 新会话的初始版本固定为内置 v1，避免上一轮的优化版本成为新的起点；已有优化版本时直接复用并重新激活，不重复创建；
- 用户如果已经手动发布过更新版本，示例保留用户版本，只标记为已优化；
- 步骤内和对比页都展示「初始版本 → 当前版本」的对比卡片：版本号、改动行数、发布说明与逐行差异；内容较长时在弹窗中查看，不撑破页面；
- 对比步骤把同一份 Skill 对比放在业务对比表上方，让「Skill 变化 → 业务症状消失」的因果关系可见。

## 与版本对比的关系

MVP 在 demo 页自建简化对比，不自动创建版本标签，也不改变 `/version-analysis` 的聚合口径。优化步骤会真实写入一条 `SkillVersion`，但不会创建版本标签或启动版本分析；后续如需复用版本标签，可由用户显式操作，demo 只预留数据结构。

## 明确不做

- 不做内置演示数据注入；
- 不做多场景示例框架；
- 不做通用远程执行或任意命令下发；
- 不代用户配置 OpenCode 执行模型。
