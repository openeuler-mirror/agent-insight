# 输入格式：归一化 trajectory.json

所有子命令只认这个格式。其他格式先归一化再分析。

## Agent-insight 导出（首选来源）

Agent-insight（`http://localhost:3000/trace`）是主要轨迹来源。在页面选中一条轨迹点「导出」，
或用 API 直接取：

```bash
# user 必须是该 trace 的 owner（列表里能看到：/api/observe/data 的 records[].user）
curl "http://localhost:3000/api/observe/traces/export?executionId=<id>&user=<owner>" -o bundle.json

python3 scripts/trace_bundle_to_trajectory.py bundle.json --out trajectory.json
```

转换契约（`agent-insight.trace-bundle` v1 → 本文格式）：

| bundle 字段 | trajectory 字段 | 说明 |
|---|---|---|
| 已采集的用户消息或明确标记为 `user` 的模型请求消息 | `user_input` 事件 | 保留来源，根轨迹第一条可用输入提供 `goal` 与 `goal_event_id` |
| `interactions[].content` 与结构化文本、思考 | `belief` 和正文 | 根据采集角色与结构化字段提取 |
| `interactions[].tool_calls[].function` | `output` 头部 | 形态 `tool: {args}\n-> {result}` |
| `interactions[].tool_calls[].output` | `output` 尾部 | 原文保留 |
| `tool_calls[].state` | `status` | `success/completed`→success，`error/failed/...`→failure；只认结构化字段 |
| `executions[].isSubagent` | `agent_name` | 子 agent 用 `subagentName` |

`query` 和标题用于展示。采集的交互或 span 通过 `meta.source_refs` 指回原始位置。内联调用的动作放在 `output` 头部；独立工具事件可把单独采集的参数放在 `input`。其他格式
（OTLP/OTLP-JSONL、mini-SWE `mini.traj.json`、pi journal、Codex session 等）需另写转换器，
产出下面的结构即可。

## 结构

```json
{
  "trace_id": "...",
  "goal": "可选任务目标（用于判定违反了什么要求）",
  "goal_event_id": "仅在目标来自采集的输入时提供",
  "metadata": { "step_semantics": "all_events", "source": "...", "provenance": {} },
  "events": [
    {
      "event_id": "唯一 ID，证据引用的锚点",
      "step_index": 0,
      "agent_name": "planner | coder | evaluator | user ...",
      "event_type": "agent.step | tool_result | plan | reflection | observation",
      "input": null,
      "belief": "模型的自述/结论（没有就填 null）",
      "output": "动作 + 结果（bash {cmd} → {out}）",
      "error": "结构化错误（只从 status/returncode 推，不从文本猜）",
      "status": "success | failure | unknown",
      "parent_id": null,
      "artifacts": [],
      "meta": { "tool": "bash", "returncode": 0, "observed_signal": "none" }
    }
  ]
}
```

## 硬性要求

| 要求 | 原因 |
|---|---|
| `step_index` 是 0-based、连续、按时间排序 | 双路检索的区间就是它 |
| `status` 只来自结构化字段 | 从文本猜状态会污染 `tool_error` 过滤 |
| `belief` 放模型自述，不要混进工具输出 | `model_output` 过滤靠它 |
| 每条 `event_id` 全局唯一 | output.json 的引用要能回查 |

缺少 `goal` 时继续用采集的失败、响应和状态做诊断。要求相关的故障需要明确且可引用的来源。
