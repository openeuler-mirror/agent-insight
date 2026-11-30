---
title: "内置任务的 Agent 运行时"
description: "了解哪些平台任务使用个人运行时设置，以及如何处理运行时不可用错误。"
keywords: ["Agent 运行时", "Pi", "OpenCode", "运行时检测", "个人默认值"]
changefreq: "monthly"
---

# 内置任务的 Agent 运行时

平台内置的 Skill 生成、优化、诊断和内部评测任务使用当前账号的运行时设置。访问平台站点的
`/config/runtimes`，即可[查看检测结果并保存个人默认值](./agent-runtimes.md)。

## 处理运行时不可用错误

当前只有 OpenCode 具备执行适配器。已保存其他运行时时，新建任务会返回
`AGENT_RUNTIME_UNAVAILABLE`。在运行时设置页选中 **OpenCode** 并点击 **保存**，然后重新发起任务。

保存的默认值用于之后新建的任务和会话。进行中的任务与历史会话继续使用原有运行时绑定。

## 能力边界

运行时选择用于缩小平台执行与用户真实 Agent 使用方式之间的差异，**不承诺不同运行时得到完全一致的结果**。工具集合、上下文管理和 Skill 加载方式不同，输出与耗时都可能不同。

普通无工具 Judge 继续使用直连模型路径，不受本页设置影响；外部客户端上的被测 Agent 和 Benchmark 执行端仍使用各自的选择机制。

接口与状态码语义见[Agent 运行时参考](../../../reference/platform/agent-runtime.md)。
