---
title: "运行与排障：Coding Agent 示例"
description: "重跑、跳过、命令行回退、重置与精确清理，以及常见失败原因。"
keywords: ["Agent Insight", "Coding 示例", "重跑", "命令行", "重置"]
changefreq: monthly
---

<a id="运行与排障-coding-agent-示例"></a>
本页说明 `/demo/coding` 的日常操作与排障。完整流程见 [Coding Agent 示例教程](../../tutorial/platform/02-coding-demo.md)。

## 每步的三种操作

| 操作 | 适用状态 | 行为 |
|-|-|-|
| 运行 / 重跑 | 未开始、已完成待确认、失败、已跳过 | 生成新的 Run，旧 Run 保留 |
| 继续 | 已完成待确认 | 推进到下一步，不产生新数据 |
| 跳过 | 仅「优化」步骤，且仅在下发失败或尚未下发时 | 标记为已跳过，后续总结会明确显示缺失；诊断必须真实运行，不能跳过；已下发优化版本后不再显示跳过 |

重跑较早的步骤会让其后未跳过的步骤回到「未开始」，并记录 `invalidatedBy`；历史 Run 不会被删除。

## 多客户端

- 只有一个在线且支持示例的客户端：自动选中。
- 多个：必须在页面上显式选择；会话创建后 `clientId` 不可变。
- 没有可用客户端：页面展示可重复执行的命令，见下节。

## 命令行回退

当客户端不支持 `RUN_DEMO_STEP`、离线，或页面提示回退时，在目标机器执行页面给出的命令：

```bash
agent-insight demo coding --session <sessionId> --step <baseline|round1|round2|verify> \
  --run <runId> --skill-version <n>
```

说明：

- 命令读取本机 `~/.agent-insight/client/config.json` 的设备凭证，不需要手工传 token；
- 执行完成后会把结果回报到同一 session 的同一 Run；
- 命令可重复执行；同一 `--run` 重复执行会返回本地缓存结果，不会重复启动 Agent；
- `--skill-version` 只对 `round1` / `round2` 生效。

## 重置

- **重置示例**：清空向导进度并结束当前 session，保留 Run 与 Trace；下次进入创建新 session。
- **同时删除本次示例 Trace**：勾选后页面弹出确认弹窗，确认即删除、取消则保留。删除范围严格按本 session 的 `runId → taskId/executionId`：
  - Execution 整棵树（root 与子 Agent）；
  - 对应 Session；
  - DiagnosisRun、AgentDebugReport、AgentDebugSkillsAnalysis；
  - TraceEvaluation、ExecutionTag、ExecutionSkill、Evaluation。
- `TraceThread` 目前没有清理路径，删除后会保留；页面会明确提示。
- 评测 Case 等用户资产不删除，只解除与本次 Trace 的关联。

## 下载示例资产

- **项目背景**：「示例系统」卡片可下载原始示例代码（zip），「修复 Agent」卡片可下载原始 Skill（`SKILL.md`）。
- **总结 → 第 1 轮修复**：可分别下载第 1 轮使用的 Skill 与原始示例代码。
- **总结 → 第 2 轮修复**：可分别下载优化后的 Skill 与优化后的示例代码。优化后的示例代码是应用参考修复后的版本，用于和 Agent 实际工作区结果对照。
- 下载走当前登录用户鉴权，不写入任何示例数据。

## 常见问题

| 现象 | 原因 | 处理 |
|-|-|-|
| 打开示例一直报 401，看不到登录入口 | 浏览器还没有有效登录凭据 | 页面会自动整页跳转到登录页；登录后回到示例。若登录方式检测超时，登录页会按本地账号展示并给出提示 |
| 接入检查一直不通过 | 没有收到任何 Trace | 完成客户端安装并触发一次真实执行 |
| 「客户端版本不支持示例执行」 | 客户端未声明 `RUN_DEMO_STEP` | 升级客户端，或使用命令行回退 |
| 「未检测到可用的 OpenCode」 | 客户端机器上 OpenCode 不可执行或版本过旧 | 安装/升级 OpenCode，确认 `opencode run --help` 可用 |
| 第 1 轮执行超时 | 模型慢或任务复杂 | 等待命令超时后重跑；不影响历史 Run |
| Trace 一直「待入库」 | 采集上传延迟 | 稍后刷新；Diagnosis 与对比会再次惰性解析 |
| 诊断一直显示「正在生成诊断报告…」 | AgentDebug 正在分析第 1 轮 Trace | 通常需要几分钟（取决于 Trace 规模）；服务重启会中断任务，页面提示失败后点「重新诊断」 |
| 优化步骤一直显示「正在自动下发优化版本…」 | 正在写入新版本并切换激活版本 | 通常几秒内完成；失败时页面给出原因，可点「重新下发」或跳过 |
| 优化步骤看不到优化记录入口 | 优化版本尚未下发，或会话来自旧版本 | 先完成优化下发；新会话会在下发后生成「持续优化」里的优化记录与跳转入口 |
| 总结页显示「暂无诊断」 | 第 1 轮 Trace 未入库，或诊断记录已不存在 | 先确认诊断步骤能打开诊断页；旧会话会在读取时按第 1 轮 Trace 回填 `diagnosisRunId`，刷新后重试 |
| 优化/总结步骤看不到 Skill 对比 | Skill 仍是初始版本或接口失败 | 先完成优化步骤；卡片左右分栏显示优化前后内容，内容较长时点「查看完整对比」 |
| 诊断后没有建议 | 报告没有可采纳的 `correctionGuidance` | 页面会说明原因；优化步骤仍会下发内置改进版本，对比里能看到差异 |
| 删除 Trace 失败 | 部分记录被其他业务引用 | 页面返回逐项计数与失败项，不会假装全部成功 |

## 数据隔离

- 修复运行解析出 root Trace 后，会自动绑定一个「示例数据」业务标签；不在注册或启动时批量注入；
- 统计排除按 `DemoRun.taskId` 而不是标签计算，标签被删除后口径仍稳定；
- Dashboard 与 Task Insight 提供「包含示例数据」筛选，默认不勾选（即默认排除）；
- 不同 session 的 Run 与 Trace 按 `taskId` 精确隔离，不按用户全局匹配。
