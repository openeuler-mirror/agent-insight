# 观测 API 通用对象

下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。

状态码与错误分类的对应关系见 [REST API 通用约定](../conventions.md#状态码与错误分类)。

## ExecutionTag（执行标签对象）

```json
{
  "id": "tag-1",
  "name": "v3",
  "kind": "version",
  "color": "#2f6fed"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 标签编号。
- `name` (string)，必填，最小 1 个字符 — 标签名称。
- `kind` (enum)，必填，取值 `"version"`、`"business"` — 标签类型：`version` 为版本标签，`business` 为业务标签。
- `color` (string)，必填，最小 1 个字符 — 显示颜色，十六进制颜色值。

## Span（Span 数据对象）

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "spanId": "0123456789abcdef",
  "name": "agent.run",
  "startTimeUnixNano": "1765435200000000000",
  "endTimeUnixNano": "1765435202500000000",
  "attributes": {
    "input": "检查订单路由规则"
  }
}
```

### 属性

- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — 所属 Trace 的编号，32 位十六进制。
- `spanId` (string)，必填，匹配 `^[0-9a-f]{16}$` — Span 编号，16 位十六进制。
- `parentSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 父 Span 编号；根 Span 为空字符串或省略。
- `name` (string)，必填 — Span 名称。
- `startTimeUnixNano` (string)，必填 — 开始时间，Unix 纳秒时间戳。
- `endTimeUnixNano` (string) — 结束时间，Unix 纳秒时间戳；进行中的 Span 省略。
- `attributes` (object)，必填 — Span 属性。

## SpanTraceBundle（Trace Span 快照对象）

```json
{
  "format": "agent-insight.trace-bundle",
  "version": 2,
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "spans": [
    {
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "name": "agent.run",
      "startTimeUnixNano": "1765435200000000000",
      "endTimeUnixNano": "1765435202500000000",
      "attributes": {
        "input": "检查订单路由规则"
      }
    }
  ]
}
```

### 属性

- `format` (enum)，必填，取值 `"agent-insight.trace-bundle"` — 文件格式，固定为 `agent-insight.trace-bundle`。
- `version` (enum)，必填，取值 `2` — 文件格式版本，当前为 2。
- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `spans` (array of [Span](#spanspan-数据对象))，必填，最小 1 项 — Trace 中的 Span 列表，至少 1 条。
