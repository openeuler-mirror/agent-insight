# OTLP 数据接收

## OtlpValue（OTLP 属性值对象）

```json
{
  "stringValue": "order-agent"
}
```

### 属性

- `stringValue` (string) — 字符串值。
- `boolValue` (boolean) — 布尔值。
- `intValue` (integer 或 string) — 整数值，JSON 中可用整数或十进制字符串表示。
- `doubleValue` (number) — 浮点数值。
- `arrayValue` (object) — 数组值。
- `kvlistValue` (object) — 键值列表。
- `bytesValue` (string) — 字节串，Base64 编码。

## 端点

### 接收 OTLP/HTTP traces

`POST /v1/projects/{projectId}/observation/otlp/v1/traces`

接收 OTLP/HTTP traces。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$` — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- `Idempotency-Key` (string)，请求头，范围 1 到 512 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `resourceSpans` (array of object) — OTLP ExportTraceServiceRequest 中的资源 Span 列表，结构遵循 OpenTelemetry 协议。

#### 返回

- `200` — 已受理全部数据，按请求编码返回空的 OTLP ExportServiceResponse。Trace 异步索引。
  - 响应头 `X-Agent-Insight-Observation-Events-Accepted` (enum)，取值 `"1"` — 仅在 Logs 请求中的结构化 Claude 上下文或协作事件已持久化后返回。未返回时此响应只确认普通 OTLP 受理。
  - 响应头 `X-Agent-Insight-Trace-Id` (string)，匹配 `^[a-f0-9]{32}$` — 仅在 Traces 请求持久接收了单个 Trace 且回执未失败时返回该 Trace ID。空批次或包含多个 Trace 的批次省略此头。
  返回 JSON，类型为 object。
  - `Content-Type: application/x-protobuf`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `401` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `403` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `409` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `413` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `415` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `503` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/otlp/v1/traces"
  -H "Authorization: Bearer <项目令牌>"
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
              "name": "agent-insight"
            },
            "spans": [
              {
                "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
                "spanId": "0123456789abcdef",
                "parentSpanId": "",
                "name": "agent.run",
                "startTimeUnixNano": "1765435200000000000",
                "endTimeUnixNano": "1765435202500000000",
                "attributes": [
                  {
                    "key": "session.id",
                    "value": {
                      "stringValue": "session-1"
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

### 接收 OTLP/HTTP logs

`POST /v1/projects/{projectId}/observation/otlp/v1/logs`

接收框架日志。协作会话、协作事件和 Claude Code 上下文使用结构化 LogRecord，业务记录持久后返回 X-Agent-Insight-Observation-Events-Accepted。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$` — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- 请求体（JSON，必填）：
  - `resourceLogs` (array of object) — OTLP ExportLogsServiceRequest 中的资源日志列表，结构遵循 OpenTelemetry 协议。

#### 返回

- `200` — 已受理全部数据，按请求编码返回空的 OTLP ExportServiceResponse。Trace 异步索引。
  - 响应头 `X-Agent-Insight-Observation-Events-Accepted` (enum)，取值 `"1"` — 仅在 Logs 请求中的结构化 Claude 上下文或协作事件已持久化后返回。未返回时此响应只确认普通 OTLP 受理。
  - 响应头 `X-Agent-Insight-Trace-Id` (string)，匹配 `^[a-f0-9]{32}$` — 仅在 Traces 请求持久接收了单个 Trace 且回执未失败时返回该 Trace ID。空批次或包含多个 Trace 的批次省略此头。
  返回 JSON，类型为 object。
  - `Content-Type: application/x-protobuf`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `401` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `403` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `413` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `415` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `503` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/otlp/v1/logs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "resourceLogs": [
      {}
    ]
  }'
```

### 接收 OTLP/HTTP metrics

`POST /v1/projects/{projectId}/observation/otlp/v1/metrics`

接收 OTLP/HTTP metrics。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$` — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- 请求体（JSON，必填）：
  - `resourceMetrics` (array of object) — OTLP ExportMetricsServiceRequest 中的资源指标列表，结构遵循 OpenTelemetry 协议。

#### 返回

- `200` — 已受理全部数据，按请求编码返回空的 OTLP ExportServiceResponse。Trace 异步索引。
  - 响应头 `X-Agent-Insight-Observation-Events-Accepted` (enum)，取值 `"1"` — 仅在 Logs 请求中的结构化 Claude 上下文或协作事件已持久化后返回。未返回时此响应只确认普通 OTLP 受理。
  - 响应头 `X-Agent-Insight-Trace-Id` (string)，匹配 `^[a-f0-9]{32}$` — 仅在 Traces 请求持久接收了单个 Trace 且回执未失败时返回该 Trace ID。空批次或包含多个 Trace 的批次省略此头。
  返回 JSON，类型为 object。
  - `Content-Type: application/x-protobuf`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `401` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `403` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `413` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `415` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)
  - `503` — 请求未受理，按请求编码返回 OTLP Status。使用定位编号检索平台日志。
    - 响应头 `X-Error-Code` (string)
    - 响应头 `X-Error-Id` (string)

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/otlp/v1/metrics"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "resourceMetrics": [
      {}
    ]
  }'
```

### 接收 OTLP 日志

`POST /v1/projects/{projectId}/observation/logs`

接收 OTLP 日志。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- 请求体（JSON，必填）：
  - `resourceLogs` (array of object)，必填 — OTLP ExportLogsServiceRequest 中的资源日志列表，结构遵循 OpenTelemetry 协议。
    - 每一项：
      - `resource` (object) — 产生日志的资源描述。
        - `attributes` (array of object) — 资源属性列表。
          - 每一项：
            - `key` (string)，必填 — 属性键。
            - `value` ([OtlpValue](#otlpvalueotlp-属性值对象))，必填 — 属性值，类型由其中一个字段表示。
        - `droppedAttributesCount` (integer)，最小 0 — 因超出数量上限而被丢弃的资源属性数量。
      - `scopeLogs` (array of object)，必填 — 按 instrumentation scope 分组的日志列表。
        - 每一项：
          - `scope` (object) — 日志所属的 instrumentation scope。
          - `logRecords` (array of object)，必填 — 日志记录列表。
            - 每一项：
              - `timeUnixNano` (string) — 日志记录时间，Unix 纳秒时间戳。
              - `observedTimeUnixNano` (string) — 日志被观测到的时间，Unix 纳秒时间戳。
              - `severityNumber` (integer)，最小 0 — 严重级别数值，遵循 OpenTelemetry 规范，例如 9 表示 INFO。
              - `severityText` (string) — 严重级别文本，例如 `INFO`。
              - `body` ([OtlpValue](#otlpvalueotlp-属性值对象)) — 日志正文。
              - `attributes` (array of object) — 日志记录的属性列表。
              - `traceId` (string) — 关联的 Trace 编号，32 位十六进制。
              - `spanId` (string) — 关联的 Span 编号，16 位十六进制。
              - `flags` (integer)，最小 0 — Trace 标志位。
          - `schemaUrl` (string) — 日志数据所遵循的 OpenTelemetry Schema 地址。
      - `schemaUrl` (string) — 日志数据所遵循的 OpenTelemetry Schema 地址。

#### 返回

- `200` — 接收 OTLP 日志
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"accepted"` — 处理状态，固定为 `accepted`。
    - `received` (integer)，必填，最小 0 — 受理的日志记录数量。
    - `sessions` (array of string) — 本次批次涉及的会话编号列表。
    - `frameworks` (object，值为 object) — 按框架统计的受理数量，键为框架标识。
      - 每一项：
        - `received` (integer)，必填，最小 0 — 该框架受理的日志记录数量。
        - `sessions` (array of string)，必填 — 该框架涉及的会话编号列表。
        - `skills` (integer)，最小 0 — 该框架涉及的 Skill 数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/logs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "resourceLogs": [
      {
        "resource": {
          "attributes": [
            {
              "key": "service.name",
              "value": {
                "stringValue": "order-agent"
              }
            }
          ],
          "droppedAttributesCount": 0
        },
        "scopeLogs": [
          {
            "scope": {
              "name": "agent-insight"
            },
            "logRecords": [
              {
                "timeUnixNano": "1765435200000000000",
                "observedTimeUnixNano": "1765435200000000000",
                "severityNumber": 9,
                "severityText": "INFO",
                "body": {
                  "stringValue": "工具调用开始"
                },
                "attributes": [
                  {
                    "key": "session.id",
                    "value": {
                      "stringValue": "session-1"
                    }
                  }
                ],
                "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
                "spanId": "0123456789abcdef",
                "flags": 1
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
  "received": 1,
  "sessions": [
    "session-1"
  ],
  "frameworks": {
    "opencode": {
      "received": 1,
      "sessions": [
        "session-1"
      ],
      "skills": 1
    }
  }
}
```

### 接收 OTLP 指标

`POST /v1/projects/{projectId}/observation/metrics`

接收 OTLP 指标。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Content-Encoding` (enum)，请求头，取值 `"identity"`、`"gzip"` — 请求体的压缩方式：`identity` 为不压缩，`gzip` 为 gzip 压缩。
- 请求体（JSON，必填）：
  - `resourceMetrics` (array of object)，必填 — OTLP ExportMetricsServiceRequest 中的资源指标列表，结构遵循 OpenTelemetry 协议。
    - 每一项：
      - `resource` (object) — 产生指标的资源描述。
        - `attributes` (array of object) — 资源属性列表。
          - 每一项：
            - `key` (string)，必填 — 属性键。
            - `value` ([OtlpValue](#otlpvalueotlp-属性值对象))，必填 — 属性值，类型由其中一个字段表示。
        - `droppedAttributesCount` (integer)，最小 0 — 因超出数量上限而被丢弃的资源属性数量。
      - `scopeMetrics` (array of object)，必填 — 按 instrumentation scope 分组的指标列表。
        - 每一项：
          - `scope` (object) — 指标所属的 instrumentation scope。
          - `metrics` (array of object)，必填 — 指标列表。
            - 每一项：
              - `name` (string)，必填，最小 1 个字符 — 指标名称。
              - `description` (string) — 指标描述。
              - `unit` (string) — 指标单位。
              - `gauge` (object) — 瞬时值指标的数据点。
              - `sum` (object) — 累计值或增量值指标的数据点。
              - `histogram` (object) — 直方图指标的数据点。
              - `exponentialHistogram` (object) — 指数直方图指标的数据点。
              - `summary` (object) — 摘要指标的数据点。
          - `schemaUrl` (string) — 指标数据所遵循的 OpenTelemetry Schema 地址。
      - `schemaUrl` (string) — 指标数据所遵循的 OpenTelemetry Schema 地址。

#### 返回

- `200` — 接收 OTLP 指标
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"accepted"` — 处理状态，固定为 `accepted`。
    - `model` (string) — 解析出的模型名称；无法解析时省略。
    - `endpoint` (string) — 解析出的服务端点；无法解析时省略。
    - `metrics` (object) — 按类型统计的已受理指标数量。
      - `gauges` (integer)，最小 0 — 受理的瞬时值指标数量。
      - `counters` (integer)，最小 0 — 受理的计数器指标数量。
      - `histograms` (integer)，最小 0 — 受理的直方图指标数量。
    - `framework` (string) — 解析出的框架标识；无法解析时省略。
    - `ignored` (boolean 或 object) — 被忽略的指标：为 `false` 表示没有忽略，为对象时按来源统计被忽略的数量。
    - `ignoredResourceMetrics` (integer)，最小 0 — 被忽略的资源指标数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/metrics"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "resourceMetrics": [
      {
        "resource": {
          "attributes": [
            {
              "key": "service.name",
              "value": {
                "stringValue": "order-agent"
              }
            }
          ],
          "droppedAttributesCount": 0
        },
        "scopeMetrics": [
          {
            "scope": {
              "name": "agent-insight"
            },
            "metrics": [
              {
                "name": "llm.calls",
                "description": "模型调用次数",
                "unit": "{call}",
                "gauge": {
                  "dataPoints": [
                    {
                      "asDouble": 5
                    }
                  ]
                }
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
  "model": "gpt-4o-mini",
  "endpoint": "/chat/completions",
  "metrics": {
    "gauges": 1,
    "counters": 0,
    "histograms": 0
  },
  "framework": "opencode",
  "ignored": false,
  "ignoredResourceMetrics": 0
}
```
