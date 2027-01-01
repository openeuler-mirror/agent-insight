# 评测集生成与清理

## Config（评测配置项对象）

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "platform": "opencode",
  "agentKey": "order-agent",
  "to": "2026-05-12T09:10:00.000Z",
  "limit": 50,
  "requestId": "00000000-0000-7000-8000-000000000000",
  "from": "2026-05-12T08:30:00.000Z"
}
```

### 属性

- `name` (string)，必填，范围 1 到 50 个字符 — 配置项名称。
- `description` (string)，必填，最大 200 个字符 — 配置项说明。
- `platform` (string)，必填，最小 1 个字符 — 运行平台标识，例如 `opencode`。
- `agentKey` (string)，必填，最小 1 个字符 — Agent 标识。
- `to` (string)，必填，format date-time，匹配 `Z$` — 结束时间，不含边界。
- `limit` (integer)，必填，范围 1 到 500 — 返回的最大条数。
- `requestId` (string)，必填，format uuid，匹配 `^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` — 发起生成的请求编号。
- `from` (string)，必填，format date-time，匹配 `Z$` — 开始时间，包含边界。

## Progress（生成进度对象）

```json
{
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "jobId": "job-1",
  "status": "generating",
  "stage": "queued",
  "stageIndex": 0,
  "totalStages": 1,
  "generatedCount": 0,
  "summary": {
    "version": 1,
    "sourceTraces": 0,
    "retainedTraces": 0,
    "candidateCount": 0,
    "duplicateCount": 0,
    "sampledOutCount": 0,
    "exclusions": [
      {
        "code": "INTERNAL_ERROR",
        "traceCount": 0,
        "turnCount": 0
      }
    ]
  },
  "error": {
    "code": "INTERNAL_ERROR",
    "message": "服务暂时不可用。",
    "errorId": "err-1",
    "requestId": "req-1"
  },
  "generationConfig": {
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "platform": "opencode",
    "agentKey": "order-agent",
    "to": "2026-05-12T09:10:00.000Z",
    "limit": 50,
    "requestId": "00000000-0000-7000-8000-000000000000",
    "from": "2026-05-12T08:30:00.000Z"
  },
  "canCancel": true,
  "canReturn": true,
  "canFinish": true
}
```

### 属性

- `datasetId` (string)，必填 — 评测集编号。
- `jobId` (string)，必填，可为 null — 作业编号。
- `status` (enum)，必填，取值 `"generating"`、`"failed"`、`"published"` — 生成状态：`generating` 生成中，`failed` 失败，`published` 已发布。
- `stage` (enum)，必填，取值 `"queued"`、`"read"`、`"dedup"`、`"stratify"`、`"sample"`、`"convert"`、`"save"`、`"complete"`、`"failed"` — 当前阶段。
- `stageIndex` (integer)，必填，范围 0 到 6 — 当前阶段的序号，从 0 开始。
- `totalStages` (integer)，必填，最小 1 — 阶段总数。
- `generatedCount` (integer)，必填，最小 0 — 已生成的用例数。
- `summary` (object)，必填，可为 null — 生成过程的统计摘要。
  - `version` (enum)，必填，取值 `1` — 版本号。
  - `sourceTraces` (integer)，必填，最小 0 — 读取的源 Trace 数量。
  - `retainedTraces` (integer)，必填，最小 0 — 保留的 Trace 数量。
  - `candidateCount` (integer)，必填，最小 0 — 候选用例数量。
  - `duplicateCount` (integer)，必填，最小 0 — 判定为重复而剔除的数量。
  - `sampledOutCount` (integer)，必填，最小 0，可为 null — 抽样剔除的数量；未抽样时为 `null`。
  - `exclusions` (array of object)，必填 — 按原因统计的排除记录列表。
    - 每一项：
      - `code` (string)，必填 — 排除原因代码。
      - `traceCount` (integer)，必填，最小 0 — 该原因排除的 Trace 数量。
      - `turnCount` (integer)，必填，最小 0 — 该原因排除的轮次数。
- `error` (object)，必填，可为 null — 生成失败的原因。
  - `code` (string)，必填 — 错误码。
  - `message` (string)，必填 — 错误说明。
  - `errorId` (string) — 错误定位编号。
  - `requestId` (string) — 请求编号。
- `generationConfig` (object)，必填，可为 null — 生成任务使用的配置；任务未开始时为 `null`。
  - `name` (string)，必填，范围 1 到 50 个字符 — 名称。
  - `description` (string)，必填，最大 200 个字符 — 说明。
  - `platform` (string)，必填，最小 1 个字符 — 运行平台标识，例如 `opencode`。
  - `agentKey` (string)，必填，最小 1 个字符 — Agent 标识。
  - `to` (string)，必填，format date-time，匹配 `Z$` — 结束时间，不含边界。
  - `limit` (integer)，必填，范围 1 到 500 — 返回的最大条数。
  - `requestId` (string)，必填，format uuid，匹配 `^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` — 请求编号。
  - `from` (string)，必填，format date-time，匹配 `Z$` — 开始时间，包含边界。
- `canCancel` (boolean)，必填 — 当前是否可以取消生成。
- `canReturn` (boolean)，必填 — 当前是否可以返回上一步。
- `canFinish` (boolean)，必填 — 当前是否可以完成并发布。

## Deletion（评测集删除进度对象）

```json
{
  "deletionId": "del-1",
  "status": "deleting"
}
```

### 属性

- `deletionId` (string)，必填 — 删除任务编号。
- `status` (enum)，必填，取值 `"deleting"`、`"deleted"`、`"cleanup_failed"` — 删除状态：`deleting` 删除中，`deleted` 已删除，`cleanup_failed` 清理失败。
- `error` (object)，可为 null — 删除失败的原因。
  - `code` (string)，必填 — 错误码。
  - `message` (string)，必填 — 错误说明。
  - `errorId` (string) — 错误定位编号。
  - `requestId` (string) — 请求编号。

## TraceBackflowSource（Trace 回流来源对象）

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "spanId": "0123456789abcdef"
}
```

### 属性

- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号。
- `revision` (string)，匹配 `^[0-9a-f]{64}$` — 版本号，从 1 开始递增。
- `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 当前 Trace 下的子 Agent 根 Span ID。省略时使用整个 Trace。

## TraceDraft（Trace 用例草稿对象）

```json
{
  "source": {
    "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "spanId": "0123456789abcdef"
  },
  "values": {
    "input": "检查订单路由规则",
    "output": "订单 ord-1001 路由至华东仓",
    "trace": {
      "resourceSpans": [
        {}
      ]
    }
  },
  "warnings": [
    "字段 output 为空，已跳过"
  ]
}
```

### 属性

- `source` (`ResolvedTraceBackflowSource`)，必填 — Trace 来源信息。
  - `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号。
  - `revision` (string)，必填，匹配 `^[0-9a-f]{64}$` — 版本号，从 1 开始递增。
  - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 当前 Trace 下的子 Agent 根 Span ID。省略时使用整个 Trace。
- `values` (object)，必填 — 键值对形式的取值，键为字段名。
  - `input` (任意)，必填 — 输入内容。
  - `output` (任意)，必填 — 输出内容。
  - `trace` (任意)，必填 — 从 Trace 提取的字段值。
- `warnings` (array of string)，必填 — 提取过程中产生的警告列表。

## BackflowReceipt（Trace 回流回执对象）

```json
{
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "caseIds": [
    "case-1"
  ],
  "inserted": 0,
  "skippedDuplicates": 0,
  "addedFields": 0
}
```

### 属性

- `datasetId` (string)，必填，范围 1 到 256 个字符 — 回流产物的评测集编号。
- `revision` (string)，必填，匹配 `^[1-9][0-9]{0,18}$` — 版本号，从 1 开始递增。
- `caseIds` (array of string)，必填 — 用例编号列表。
- `inserted` (integer)，必填，最小 0 — 新增的用例数。
- `skippedDuplicates` (integer)，必填，最小 0 — 因重复而跳过的用例数。
- `addedFields` (integer)，必填，最小 0 — 新增的字段数。

## BackflowTarget（回流目标对象）

```json
{
  "mode": "new",
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ]
}
```

### 属性

- `mode` 为 `"new"`：
  - `mode` (enum)，必填，取值 `"new"` — 回流模式：`new` 新建评测集，`existing` 追加到既有评测集。
  - `name` (string)，必填，范围 1 到 100 个字符 — 新建评测集的名称。
  - `description` (string)，最大 2000 个字符 — 新建评测集的说明。
  - `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，必填，范围 1 到 50 项 — 追加到既有评测集的新字段定义列表。
- 或 `mode` 为 `"existing"`：
  - `mode` (enum)，必填，取值 `"existing"` — 回流模式：`new` 新建评测集，`existing` 追加到既有评测集。
  - `datasetId` (string)，必填，范围 1 到 256 个字符 — 评测集编号。
  - `revision` (string)，必填，匹配 `^[1-9][0-9]{0,18}$` — 版本号，从 1 开始递增。
  - `newFields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，最大 50 项 — 追加到既有评测集的新字段定义列表。

## 端点

### 查询可选的 Trace 平台和 Agent

`GET /v1/projects/{projectId}/evaluation/datasets/generation-options`

from/to 必须同时提供，采用 UTC。允许 24 小时、7 天或 30 天。省略时使用最近 7 天。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `from` (string)，查询，format date-time，匹配 `Z$` — 开始时间，包含边界。
- `to` (string)，查询，format date-time，匹配 `Z$` — 结束时间，不含边界。
- `platform` (string)，查询，最小 1 个字符 — 运行平台标识，例如 `opencode`。

#### 返回

- `200` — 候选范围
  返回一个对象，字段如下：
    - `platforms` (array of object)，必填 — 可选的运行平台列表。
      - 每一项：
        - `id` (string)，必填 — 平台标识。
        - `label` (string)，必填 — 平台显示名称。
    - `agents` (array of object)，必填 — 可选的 Agent 列表。
      - 每一项：
        - `agentKey` (string)，必填 — Agent 标识。
        - `name` (string)，必填 — Agent 名称。
        - `traceCount` (integer)，必填，最小 0 — 该 Agent 的 Trace 数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets/generation-options?from=2026-05-12T08%3A30%3A00.000Z&to=2026-05-12T09%3A10%3A00.000Z&platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "platforms": [
    {
      "id": "1",
      "label": "订单路由"
    }
  ],
  "agents": [
    {
      "agentKey": "order-agent",
      "name": "订单路由评测",
      "traceCount": 0
    }
  ]
}
```

### 从已有 Trace 生成评测集

`POST /v1/projects/{projectId}/evaluation/datasets/trace-generation`

根据项目、身份、页面所选平台和 Agent 固定来源。相同 UUIDv7 requestId 和配置重试返回同一任务。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[Config](#config评测配置项对象)，属性见上文。

#### 返回

- `202` — 已受理
  返回一个对象，字段如下：
    - `datasetId` (string)，必填 — 评测集编号。
    - `jobId` (string)，必填 — 作业编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets/trace-generation"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "platform": "opencode",
    "agentKey": "order-agent",
    "to": "2026-05-12T09:10:00.000Z",
    "limit": 50,
    "requestId": "00000000-0000-7000-8000-000000000000",
    "from": "2026-05-12T08:30:00.000Z"
  }'
```

响应：

```json
{
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "jobId": "job-1"
}
```

### 查询生成进度与筛选明细

`GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation`

查询生成进度与筛选明细。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，最小 1 个字符 — 评测集编号。

#### 返回

- `200` — 任务进度
  返回一个 [Progress](#progress生成进度对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 正在清理，details 给出清理编号

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/generation"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "jobId": "job-1",
  "status": "generating",
  "stage": "queued",
  "stageIndex": 0,
  "totalStages": 1,
  "generatedCount": 0,
  "summary": {
    "version": 1,
    "sourceTraces": 0,
    "retainedTraces": 0,
    "candidateCount": 0,
    "duplicateCount": 0,
    "sampledOutCount": 0,
    "exclusions": [
      {
        "code": "INTERNAL_ERROR",
        "traceCount": 0,
        "turnCount": 0
      }
    ]
  },
  "error": {
    "code": "INTERNAL_ERROR",
    "message": "服务暂时不可用。",
    "errorId": "err-1",
    "requestId": "req-1"
  },
  "generationConfig": {
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "platform": "opencode",
    "agentKey": "order-agent",
    "to": "2026-05-12T09:10:00.000Z",
    "limit": 50,
    "requestId": "00000000-0000-7000-8000-000000000000",
    "from": "2026-05-12T08:30:00.000Z"
  },
  "canCancel": true,
  "canReturn": true,
  "canFinish": true
}
```

### 释放生成筛选明细

`DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation`

只释放筛选明细，不删除评测集或停止任务。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，最小 1 个字符 — 评测集编号。

#### 返回

- `204` — 已释放
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 取消生成并清理未发布数据

`POST /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation/cancel`

取消并删除未发布的数据集，已发布数据集返回状态冲突。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，最小 1 个字符 — 评测集编号。

#### 返回

- `202` — 清理已受理
  返回一个 [Deletion](#deletion评测集删除进度对象) 对象。
- `204` — 已清理
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/generation/cancel"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deletionId": "del-1",
  "status": "deleting"
}
```

### 删除有权限管理的评测集

`DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}`

普通评测集从列表与最新版本入口移除，已保存版本及操作回执仍可读取。生成评测集删除后可通过清理回执确认结果。系统维护的 Benchmark 与内置可靠性集禁止删除。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，最小 1 个字符 — 评测集编号。
- `If-Match` (string)，请求头 — 带双引号的当前已发布版本号。版本已更新时返回 409。

#### 返回

- `200` — 普通评测集已删除
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 操作是否成功。
- `202` — 清理已受理
  返回一个 [Deletion](#deletion评测集删除进度对象) 对象。
- `204` — 已移除评测集
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "success": true
}
```

### 查询评测集清理进度

`GET /v1/projects/{projectId}/evaluation/datasets/deletions/{deletionId}`

查询评测集清理进度。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `deletionId` (string)，路径，必填，最小 1 个字符 — 删除任务编号。

#### 返回

- `200` — 清理状态
  返回一个 [Deletion](#deletion评测集删除进度对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets/deletions/del-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deletionId": "del-1",
  "status": "deleting"
}
```

### 从 Trace 形成用例草稿

`POST /v1/projects/{projectId}/evaluation/datasets/trace-drafts`

可按 Trace 当前版本取数据，或显式指定版本。携带 spanId 时仅生成该子 Agent 的用例草稿。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- 请求体（JSON，必填）：[TraceBackflowSource](#tracebackflowsourcetrace-回流来源对象)，属性见上文。

#### 返回

- `200` — 成功
  返回一个 [TraceDraft](#tracedrafttrace-用例草稿对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets/trace-drafts"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "spanId": "0123456789abcdef"
  }'
```

响应：

```json
{
  "source": {
    "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "spanId": "0123456789abcdef"
  },
  "values": {
    "input": "检查订单路由规则",
    "output": "订单 ord-1001 路由至华东仓",
    "trace": {
      "resourceSpans": [
        {}
      ]
    }
  },
  "warnings": [
    "字段 output 为空，已跳过"
  ]
}
```

### 创建评测集或按版本追加 Trace 用例

`POST /v1/projects/{projectId}/evaluation/datasets/backflow`

校验项目、Trace 访问范围、写入权限、目标版本、Case 字段和映射。按来源等信息去重；版本不一致返回 409。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 8 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `target` ([BackflowTarget](#backflowtarget回流目标对象))，必填
  - `cases` (array of object)，必填，范围 1 到 100 项 — 用例列表。
    - 每一项：
      - `source` (`ResolvedTraceBackflowSource`)，必填 — 来源。
        - `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号。
        - `revision` (string)，必填，匹配 `^[0-9a-f]{64}$` — 版本号，从 1 开始递增。
        - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 当前 Trace 下的子 Agent 根 Span ID。省略时使用整个 Trace。
      - `values` (object)，必填 — 键值对形式的取值，键为字段名。
  - `fieldMappings` (array of object)，必填 — 字段映射，键为评测集字段名，值为 Trace 字段路径。
    - 每一项：
      - `key` (string)，必填，最小 1 个字符 — 标识键。
      - `source` (enum)，必填，取值 `"input"`、`"output"`、`"trace"`、`"none"` — 来源。

#### 返回

- `200` — 成功
  返回一个 [BackflowReceipt](#backflowreceipttrace-回流回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `413` — 请求体超过 64 MiB，或写入后的评测集超过文档大小限制
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets/backflow"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "target": {
      "mode": "new",
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "fields": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "type": "text"
        }
      ]
    },
    "cases": [
      {
        "source": {
          "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "spanId": "0123456789abcdef"
        },
        "values": {
          "order_id": "ord-1001"
        }
      }
    ],
    "fieldMappings": [
      {
        "key": "task-completion",
        "source": "input"
      }
    ]
  }'
```

响应：

```json
{
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "caseIds": [
    "case-1"
  ],
  "inserted": 0,
  "skippedDuplicates": 0,
  "addedFields": 0
}
```
