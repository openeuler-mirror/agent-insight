# Langfuse 兼容接入

## LangfuseTraceReceipt（Langfuse 接收回执对象）

```json
{
  "status": "accepted",
  "received": 2,
  "persisted": 2,
  "deduplicated": 0,
  "sessions": [
    "session-1"
  ]
}
```

### 属性

- `status` (enum)，必填，取值 `"accepted"`、`"partial"` — 受理状态：`accepted` 为全部受理，`partial` 为部分拒绝。
- `received` (integer)，必填，最小 0 — 接收到的 Span 数量。
- `persisted` (integer)，最小 0 — 已持久化的 Span 数量。
- `deduplicated` (integer)，最小 0 — 按 Trace 编号去重后丢弃的 Span 数量。
- `sessions` (array of string)，必填 — 本次批次涉及的会话编号列表。
- `rejected` (object，值为 object) — 被拒绝的 Span 统计，键为拒绝原因代码。
  - 每一项：
    - `events` (integer)，必填，最小 0 — 被拒绝的 Span 数量。
    - `reason` (string)，必填 — 拒绝原因。

## OtlpAttribute（OTLP 属性对象）

```json
{
  "key": "service.name",
  "value": {
    "stringValue": "order-agent"
  }
}
```

### 属性

- `key` (string)，必填 — 属性键。
- `value` ([OtlpValue](#otlpvalueotlp-属性值对象))，必填

## OtlpResourceSpans（OTLP 资源 Span 对象）

```json
{
  "resource": {
    "attributes": [
      {
        "key": "service.name",
        "value": {
          "stringValue": "order-agent"
        }
      }
    ]
  },
  "scopeSpans": [
    {
      "scope": {
        "name": "agent-insight",
        "version": "1.0.0",
        "attributes": []
      },
      "spans": [
        {
          "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "spanId": "0123456789abcdef",
          "parentSpanId": "",
          "name": "agent.run",
          "kind": 1,
          "startTimeUnixNano": "1765435200000000000",
          "endTimeUnixNano": "1765435202500000000",
          "attributes": [
            {
              "key": "service.name",
              "value": {
                "stringValue": "order-agent"
              }
            }
          ]
        }
      ]
    }
  ]
}
```

### 属性

- `resource` (object) — 产生 Span 的资源描述。
  - `attributes` (array of [OtlpAttribute](#otlpattributeotlp-属性对象)) — 资源属性列表。
- `scopeSpans` (array of [OtlpScopeSpans](#otlpscopespansotlp-作用域-span-对象))，必填 — 按 instrumentation scope 分组的 Span 列表。

## OtlpScopeSpans（OTLP 作用域 Span 对象）

```json
{
  "scope": {
    "name": "agent-insight",
    "version": "1.0.0",
    "attributes": []
  },
  "spans": [
    {
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "parentSpanId": "",
      "name": "agent.run",
      "kind": 1,
      "startTimeUnixNano": "1765435200000000000",
      "endTimeUnixNano": "1765435202500000000",
      "attributes": [
        {
          "key": "service.name",
          "value": {
            "stringValue": "order-agent"
          }
        }
      ]
    }
  ]
}
```

### 属性

- `scope` (object) — Span 所属的 instrumentation scope。
  - `name` (string) — scope 名称。
  - `version` (string) — scope 版本。
  - `attributes` (array of [OtlpAttribute](#otlpattributeotlp-属性对象)) — scope 属性列表。
- `spans` (array of [OtlpSpan](#otlpspanotlp-span-对象))，必填 — 该 scope 下的 Span 列表。

## OtlpTraceExport（OTLP Trace 导出对象）

```json
{
  "resourceSpans": [
    {
      "resource": {
        "attributes": [
          {
            "key": "service.name",
            "value": {
              "stringValue": "order-agent"
            }
          }
        ]
      },
      "scopeSpans": [
        {
          "scope": {
            "name": "agent-insight",
            "version": "1.0.0",
            "attributes": []
          },
          "spans": [
            {
              "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
              "spanId": "0123456789abcdef",
              "parentSpanId": "",
              "name": "agent.run",
              "kind": 1,
              "startTimeUnixNano": "1765435200000000000",
              "endTimeUnixNano": "1765435202500000000",
              "attributes": [
                {
                  "key": "service.name",
                  "value": {
                    "stringValue": "order-agent"
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

### 属性

- `resourceSpans` (array of [OtlpResourceSpans](#otlpresourcespansotlp-资源-span-对象))，必填 — 按资源分组的 Span 数据，结构遵循 OpenTelemetry 协议。

## OtlpSpan（OTLP Span 对象）

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "spanId": "0123456789abcdef",
  "parentSpanId": "",
  "name": "agent.run",
  "kind": 1,
  "startTimeUnixNano": "1765435200000000000",
  "endTimeUnixNano": "1765435202500000000",
  "attributes": [
    {
      "key": "service.name",
      "value": {
        "stringValue": "order-agent"
      }
    }
  ]
}
```

### 属性

- `traceId` (string)，必填，匹配 `^[0-9a-fA-F]{32}$` — Trace 编号，32 位十六进制。
- `spanId` (string)，必填，匹配 `^[0-9a-fA-F]{16}$` — Span 编号，16 位十六进制。
- `parentSpanId` (string)，匹配 `^(?:[0-9a-fA-F]{16})?$` — 父 Span 编号，16 位十六进制；根 Span 为空字符串。
- `name` (string)，必填 — Span 名称。
- `kind` (integer 或 enum) — Span 类型：`0` 未指定，`1` 内部，`2` 服务端，`3` 客户端，`4` 生产者，`5` 消费者，或对应的枚举名称。
- `startTimeUnixNano` (string 或 integer)，必填 — 开始时间，Unix 纳秒时间戳。
- `endTimeUnixNano` (string 或 integer)，必填 — 结束时间，Unix 纳秒时间戳。
- `attributes` (array of [OtlpAttribute](#otlpattributeotlp-属性对象)) — Span 属性列表。

## OtlpValue（OTLP 属性值对象）

```json
{
  "stringValue": "order-agent"
}
```

### 属性

- 包含 `stringValue`：
  - `stringValue` (string)，必填 — 字符串值。
- 或 包含 `boolValue`：
  - `boolValue` (boolean)，必填 — 布尔值。
- 或 包含 `intValue`：
  - `intValue` (string 或 integer)，必填 — 整数值，JSON 中可用整数或十进制字符串表示。
- 或 包含 `doubleValue`：
  - `doubleValue` (number)，必填 — 浮点数值。
- 或 包含 `bytesValue`：
  - `bytesValue` (string)，必填，format byte — 字节串，Base64 编码。
- 或 包含 `arrayValue`：
  - `arrayValue` (object)，必填 — 数组值，各元素放在 `values` 中。
    - `values` (array of [OtlpValue](#otlpvalueotlp-属性值对象))，必填 — 数组或键值列表的元素。
- 或 包含 `kvlistValue`：
  - `kvlistValue` (object)，必填 — 键值列表，各元素放在 `values` 中。
    - `values` (array of [OtlpAttribute](#otlpattributeotlp-属性对象))，必填 — 数组或键值列表的元素。

## 端点

### 受理 Langfuse SDK 的 Trace

`POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces`

验证凭据与账号的绑定关系以及其项目上报权限。Span 声明的用户和项目不能改变已认证的归属。服务端从标准 OTLP 中提取 Span，响应保持旧 SDK 可接受的 HTTP 200 格式。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$`，范围 1 到 128 个字符 — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"`，默认 `"identity"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- 请求体（JSON，必填）：[OtlpTraceExport](#otlptraceexportotlp-trace-导出对象)，属性见上文。

#### 返回

- `200` — 已通过认证并受理 Trace
  返回一个 [LangfuseTraceReceipt](#langfusetracereceiptlangfuse-接收回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 认证、项目权限、格式或受理失败
  - `403` — 认证、项目权限、格式或受理失败
  - `413` — 批次超出上限时返回标准错误。部分已受理时返回已受理、持久化和拒绝的计数，客户端按旧 SDK 错误路径处理。
  - `415` — 认证、项目权限、格式或受理失败

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/langfuse/api/public/otel/v1/traces"
  -H "Authorization: Basic <LangfuseBasic>"
  -H "Content-Type: application/json"
  -d '{
    "resourceSpans": [
      {
        "resource": {
          "attributes": [
            {
              "key": "service.name",
              "value": {
                "stringValue": "order-agent"
              }
            }
          ]
        },
        "scopeSpans": [
          {
            "scope": {
              "name": "agent-insight",
              "version": "1.0.0",
              "attributes": []
            },
            "spans": [
              {
                "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
                "spanId": "0123456789abcdef",
                "parentSpanId": "",
                "name": "agent.run",
                "kind": 1,
                "startTimeUnixNano": "1765435200000000000",
                "endTimeUnixNano": "1765435202500000000",
                "attributes": [
                  {
                    "key": "service.name",
                    "value": {
                      "stringValue": "order-agent"
                    }
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  }'
```

响应：

```json
{
  "status": "accepted",
  "received": 2,
  "persisted": 2,
  "deduplicated": 0,
  "sessions": [
    "session-1"
  ]
}
```
