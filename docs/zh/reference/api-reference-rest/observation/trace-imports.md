# Trace 导入与快照

## Receipt（导入回执对象）

```json
{
  "receiptId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "state": "accepted",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `receiptId` (string)，必填，format uuid — 回执编号。
- `state` (enum)，必填，取值 `"accepted"`、`"indexed"`、`"failed"` — 处理状态：`accepted` 已受理，`indexed` 已建立索引，`failed` 处理失败。
- `sha256` (string)，必填，匹配 `^[0-9a-f]{64}$` — 原始请求内容的 SHA-256 摘要，64 位十六进制。
- `errorId` (string)，format uuid — 处理失败时的错误定位编号。

## TraceEvidence（Trace 证据快照对象）

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "artifact": {
    "projectId": "default",
    "id": "artifact-1",
    "revision": "2",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "sizeBytes": 2048
  }
}
```

### 属性

- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `revision` (string)，必填，匹配 `^[0-9a-f]{64}$` — 快照对应的 Trace 版本，64 位十六进制摘要。
- `artifact` (object)，必填 — 保存快照的制品引用。
  - `projectId` (string)，必填 — 制品所在的项目编号。
  - `id` (string)，必填 — 制品编号。
  - `revision` (string)，必填 — 制品版本号。
  - `digest` (string)，必填 — 制品内容的摘要。
  - `sizeBytes` (integer)，必填，最小 1 — 制品大小，单位为字节。

## 端点

### 接收 OTLP Trace

`POST /v1/projects/{projectId}/observation/traces`

接收 OTLP JSON 或 Protobuf。支持 gzip 和未压缩内容，保留调用者实际提交的原始字节。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，最大 512 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：

#### 返回

- `202` — 原始批次和回执已保存。索引进度可按回执查询。
  返回一个 [Receipt](#receipt导入回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 错误响应
  - `401` — 错误响应
  - `403` — 错误响应
  - `409` — 错误响应
  - `413` — 请求体或解压内容超过大小限制。
  - `415` — 不支持请求媒体类型或压缩方式。
  - `503` — 错误响应

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/traces"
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
                "name": "agent.run",
                "startTimeUnixNano": "1765435200000000000",
                "endTimeUnixNano": "1765435202500000000"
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
  "receiptId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "state": "accepted",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 提交Trace 列表imports

`POST /v1/projects/{projectId}/observation/traces/imports`

导入 Trace。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- 请求体（JSON，必填）：
  - `format` 为 `"agent-insight.trace-bundle"`：
    - `format` (enum)，必填，取值 `"agent-insight.trace-bundle"` — 导入文件格式，固定为 `agent-insight.trace-bundle`。
    - `version` (enum)，必填，取值 `1` — 导入文件格式版本；执行记录格式为 1。
    - `rootExecutionId` (string)，必填 — 根执行编号，32 位十六进制。
    - `executions` (array of object)，必填 — 按执行归档的执行记录列表。
  - 或 `format` 为 `"agent-insight.trace-bundle"`：
    - `format` (enum)，必填，取值 `"agent-insight.trace-bundle"` — 文件格式，固定为 `agent-insight.trace-bundle`。
    - `version` (enum)，必填，取值 `2` — 文件格式版本，当前为 2。
    - `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
    - `spans` (array of [Span](common.md#spanspan-数据对象))，必填，最小 1 项 — Trace 中的 Span 列表，至少 1 条。

#### 返回

- `201` — Trace 已保存并可以查询
  返回一个对象，字段如下：
    - 包含 `executionCount`、`subagentCount`：
      - `rootExecutionId` (string)，必填，匹配 `^[0-9a-f]{32}$` — 根执行编号，32 位十六进制。
      - `executionCount` (integer)，必填，最小 0 — 导入的执行记录数量。
      - `subagentCount` (integer)，必填，最小 0 — 其中子 Agent 执行的数量。
    - 或 包含 `spanCount`：
      - `rootExecutionId` (string)，必填，匹配 `^[0-9a-f]{32}$` — 根执行编号，32 位十六进制。
      - `spanCount` (integer)，必填，最小 1 — 导入的 Span 数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 错误响应
  - `503` — 错误响应
  - `401`、`403`、`413`、`415` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/traces/imports"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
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
  }'
```

响应：

```json
{
  "rootExecutionId": "b1b2c3d4e5f60718293a4b5c6d7e8f90",
  "executionCount": 3,
  "subagentCount": 2
}
```

### 保存指定 Trace 版本的不可变证据

`POST /v1/projects/{projectId}/observation/traces/{traceId}/snapshots`

同一项目、调用身份和操作编号可重复请求原有快照。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `traceId` (string)，路径，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 512 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `revision` (string)，必填，匹配 `^[0-9a-f]{64}$` — 要保存的 Trace 版本，64 位十六进制摘要。

#### 返回

- `201` — 已保存的证据引用
  返回一个 [TraceEvidence](#traceevidencetrace-证据快照对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — Trace 版本已改变，或该操作编号用于其他快照

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90/snapshots"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 73d63fce-91c3-e4e5-cde0-e698572d2b8f"
  -d '{
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }'
```

响应：

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "artifact": {
    "projectId": "default",
    "id": "artifact-1",
    "revision": "2",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "sizeBytes": 2048
  }
}
```

### 查询上报回执

`GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}`

查询上报回执。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `receiptId` (string)，路径，必填，format uuid — 上报回执编号。

#### 返回

- `200` — 上报回执及当前处理状态
  返回一个 [Receipt](#receipt导入回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 错误响应
  - `503` — 错误响应
  - `401`、`403` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/trace-batches/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "receiptId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "state": "accepted",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 下载原始上报内容

`GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}/raw`

下载原始上报内容。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `receiptId` (string)，路径，必填，format uuid — 上报回执编号。

#### 返回

- `200` — 原始请求字节
  - `Content-Type: application/octet-stream`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 错误响应
  - `503` — 错误响应
  - `401`、`403` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。
