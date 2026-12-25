# OTLP 字段与多轮 Trace

[文档中心](../../README.md) · [English](../../en/reference/otlp-attributes.md)

[上报地址和认证](README.md) · [开发采集器](../how-to/observability/develop-collector.md) · [跨会话协作](../how-to/observability/collaboration.md)

## 从源事件映射到 Span

以下按[平台解析入口](../../../packages/core/observation/application/trace-input.ts)说明 OTLP JSON。字段名带 `agent_insight.` 的是平台约定。先保留框架原始执行关系，再做必要的转换。

| 位置 | 字段 | 映射规则 |
| --- | --- | --- |
| Resource | `service.name`、`agent_insight.framework` | 标明来源与框架。进程服务多个 Agent 时，各执行主体信息放在相应 Span 上 |
| Span | `traceId`、`spanId`、`parentSpanId` | 分别用 32、16、16 位十六进制字符串。根节点省略父 ID。重试保留原 ID，新调用使用新 Span ID |
| Span | `name`、`startTimeUnixNano`、`endTimeUnixNano` | 使用实际名称和纳秒整数字符串。不要把毫秒直接填入纳秒字段，也不要用上报时间代替执行时间 |
| attributes | `gen_ai.agent.id`、`gen_ai.agent.name` | 稳定身份和显示名称分开。企业九问使用设备目录中的稳定 ID，不能把主 Agent 身份复制给其他执行主体 |
| attributes | `gen_ai.conversation.id`、`agent_insight.session_turn` | 会话标识与本次请求边界。后者用 `boolValue: true`，只在适用的顶层请求上标记 |
| attributes | `input`、`output` | 保留每次请求的实际输入和回答。按来源脱敏，不写入访问凭据 |
| Span | `status.code` | 错误可用 `2` 或 `STATUS_CODE_ERROR`，保留原调用的错误状态 |

同一会话的不同请求可以共用 Trace ID，每个请求有自己的 Span ID。模型网关的请求 ID 用于[关联推理](../how-to/observability/inference-gateway.md)，不能替代父 Span ID。多条独立 Trace 需要表达委托关系时，使用协作事件。

## 框架上报差异

- 链路追踪和普通实验使用 JiuwenSwarm 主任务的用户正文。若 `openjiuwen.span.input` 带有「你收到一条消息：」或 `You receive a new message:` 前缀，平台从最外层 `type` 为 `user input` 的 JSON 中提取字符串 `content`。用户粘贴的完整消息示例会原样显示，原始 Span 保持不变。升级时，部署流程中的 `npm run observation:migrate` 会根据原始 Span 重建历史摘要，无需重新采集。
- 九问根 Span 没有名称时，单 Agent 取主 Agent（`main_agent`）的 `gen_ai.agent.name`，Team 取顶层负责人（`team_leader`）的名称。仅当执行主体和名称都唯一时才补全，成员和子 Agent 不参与。根 Span 已有的名称和企业目录 ID 保持不变。
- JiuwenSwarm 的 `llm.call` 支持 `gen_ai.usage.prompt_tokens` 和 `gen_ai.usage.completion_tokens`。团队负责人发送 `team.completed` 后，平台沿父链确认所属请求。父节点未到齐或内层团队单独完成时，外层任务保持原状态。根节点明确上报的运行、失败或中断状态优先。
- Claude Code 的标题生成、提示建议和后台摘要请求保留在原始日志中，不计入用户对话的模型调用和 Token。标准时间缺失时，可用 `event.timestamp` 的 ISO 时间或 Unix 时间戳，纳秒值建议使用十进制字符串。
- Codex 缺少模型请求起点时，采集器从本轮开始、上次模型结束和最近工具结束中取最晚时间估算模型区间。估算值可能包含客户端处理时间。
- 详情的 Token 排行优先采用有效的正总量。没有总量或总量为零时，用输入、输出和独立推理计数求和。明确上报的零值和未提供用量分开展示。

## 在本地复算两轮对话

下面从仓库根目录直接调用解析器，不写数据库。第一轮运行 3 秒，空闲 60 秒，第二轮运行 2 秒。即使第二轮先到，平台仍按开始时间排序。总跨度为 65 秒，有效耗时为 5 秒。

```sh
node --import tsx - <<'JS'
const assert = require('node:assert/strict');
const { parseOtlp } = require('./packages/core/observation/application/trace-input.ts');
const traceId = 'a'.repeat(32);
const str = (key, stringValue) => ({ key, value: { stringValue } });
function request(id, start, end, input, output) {
  return { name: 'Orders', traceId, spanId: id.repeat(16),
    startTimeUnixNano: String(BigInt(start) * 1000000000n),
    endTimeUnixNano: String(BigInt(end) * 1000000000n),
    attributes: [str('gen_ai.conversation.id', 'orders-1'), str('gen_ai.agent.name', 'Orders'),
      { key: 'agent_insight.session_turn', value: { boolValue: true } },
      str('input', input), str('output', output)] };
}
const first = request('1', 1, 4, 'Order status?', 'Ready');
const last = request('2', 64, 66, 'Order total?', '103');
const parse = spans => parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const all = parse([last, first]);
const root = all.find(s => !s.parentSpanId);
assert.equal(all.length, 3);
assert.equal(root.attributes.input, 'Order status?');
assert.equal(root.attributes.output, '103');
assert.equal(root.attributes['agent_insight.active_duration_ms'], '5000');
assert.equal(root.attributes['agent_insight.turn_count'], 2);
for (const row of [first, last]) {
  assert.equal(parse([row]).find(s => !s.parentSpanId).spanId, root.spanId);
  assert.equal(all.find(s => s.spanId === row.spanId).parentSpanId, root.spanId);
}
JS
```

[会话投影](../../../packages/core/observation/application/session-turns.ts)只处理带标记、无父节点且有会话 ID 的请求。平台用 Trace ID 确定稳定的会话根节点，原请求保留 Span ID、成为其子节点。不要自行再造根节点或给每条 user 消息都加标记。

- 根节点取第一轮输入、最后一轮输出和最后一轮状态。评测一条包含多个无关任务的会话前，确认预期答案对应最后输出。
- 有效耗时取各轮区间的并集，重叠时间只算一次。父子 Span 并行或嵌套时相加会重复。模型用量留在实际调用上。
- 本例检查解析和稳定身份。跨批次落库还需验证重启、乱序、重复上报、列表分页和详情一致性，见[采集验收](../how-to/observability/develop-collector.md)。

## Logs 与 Metrics

Claude Code 的补充上下文使用 `agent_insight.claude.context`，协作记录使用 `agent_insight.collaboration.session` 和 `agent_insight.collaboration.event`。原生事件按来源转换，普通日志不会自动形成完整调用树。指标点走 Metrics，涉及关联时保留 exemplar 的 Trace 和 Span 身份。JSON 和 protobuf 的解析差异见[传输测试](../../../test/UT/core/observation/otlp-wire.test.ts)。
