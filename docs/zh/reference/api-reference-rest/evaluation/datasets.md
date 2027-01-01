# 评测集管理

## DatasetPage（评测集分页对象）

```json
{
  "items": []
}
```

### 属性

- `items` (array of [DatasetSummary](skill-workbench.md#datasetsummary评测集摘要对象))，必填 — 当前页的记录列表。
- `nextCursor` (string)，format uuid — 下一页游标；末页省略。

## DatasetCase（评测用例对象）

普通和轨迹用例在参考输出非空时允许提交空输入。可靠性用例必须提供非空输入。

```json
{
  "id": "1",
  "input": "检查订单路由规则",
  "expectedOutput": "订单 ord-1001 路由至华东仓",
  "tags": [
    "v3"
  ],
  "values": {
    "order_id": "ord-1001"
  }
}
```

### 属性

- `id` (string)，最大 120 个字符 — 用例编号。
- `input` (string)，必填，最大 200000 个字符 — 用例输入。
- `expectedOutput` (string)，最大 200000 个字符 — 参考输出。
- `evaluationFocus` (string)，最大 10000 个字符 — 评测关注点。
- `trajectory` (string)，最大 200000 个字符 — 参考轨迹。
- `tags` (array of string)，最大 40 项 — 用例标签列表。
- `rootCauses` (任意) — 旧版数据集的参考要点缓存。
- `rootCauseMeta` (任意) — 旧版参考答案摘要与提取状态，用于验证缓存。
- `traceSource` (object) — 用例来源的 Trace 信息。
  - `taskId` (string)，必填 — 任务编号。
  - `traceId` (string)，必填 — Trace 编号。
  - `revision` (string)，必填 — 版本号，从 1 开始递增。
  - `spanId` (string) — Span 编号，16 位十六进制。
- `values` (object) — 键与自定义字段定义一致
- `turns` (array of `ConversationTurn`)，范围 1 到 20 项 — 多轮对话的轮次列表。
  - 每一项：
    - `id` (string)，范围 1 到 100 个字符 — 编号。
    - `input` (string)，必填，范围 1 到 20000 个字符 — 输入内容。
    - `expectedOutput` (string)，最大 20000 个字符 — 参考输出。
    - `expectation` (`ConversationTurnExpectation`)
      - `outputMatch` (enum)，取值 `"exact"`、`"contains"`
      - `contains` (string)，最大 20000 个字符
      - `pattern` (string)，最大 2000 个字符
      - `expectedSkill` (string)，最大 200 个字符
      - `state` (string)，最大 200 个字符 — 状态。
      - `requiredTools` (array of object)，最大 30 项
        - 每一项：
          - `name` (string)，必填，范围 1 到 200 个字符 — 名称。
          - `arguments` (object)
      - `forbiddenTools` (array of string)，最大 30 项
      - `toolOrder` (array of string)，最大 30 项
      - `fields` (array of object)，最大 50 项 — 字段定义列表。
        - 每一项：
          - `path` (string)，必填，范围 1 到 200 个字符 — 字段取值在 Trace 中的路径。
          - `type` (enum)，取值 `"string"`、`"number"`、`"boolean"`、`"array"`、`"object"` — 字段类型：`text` 文本，`number` 数值，`boolean` 布尔，`json` JSON。
          - `required` (boolean)，默认 `true` — 是否必须选用该评估器。
          - `equals` (任意)
          - `min` (number) — 取值下限。
          - `max` (number) — 取值上限。
          - `enum` (array of 任意)，最大 100 项
      - `blocking` (boolean)，默认 `true`

## DatasetVersion（评测集版本对象）

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "targetAgent": "order-agent",
  "targetSkill": "order-routing",
  "tags": [
    "v3"
  ],
  "datasetKind": "ideal_output",
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "caseCount": 0,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ],
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "tags": [
        "v3"
      ],
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```

### 属性

- `name` (string)，必填，最大 100 个字符 — 评测集名称。
- `description` (string)，必填，最大 2000 个字符 — 说明。
- `targetAgent` (string)，必填，最大 128 个字符 — 目标 Agent 名称。
- `targetSkill` (string)，必填，最大 128 个字符 — 目标 Skill 名称。
- `tags` (array of string)，必填，最大 40 项 — 标签列表。
- `datasetKind` (enum)，必填，取值 `"ideal_output"`、`"trajectory"`、`"reliability"`、`"benchmark"` — 评测集类型：`ideal_output` 理想输出，`trajectory` 轨迹，`reliability` 可靠性，`benchmark` 接入的 Benchmark。
- `id` (string)，必填，format uuid — 编号。
- `revision` (string)，必填，匹配 `^[1-9][0-9]{0,18}$` — 版本号，从 1 开始递增。
- `digest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容摘要，格式为 `sha256:` 加 64 位十六进制。
- `caseCount` (integer)，必填，最小 0 — 用例数量。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `updatedAt` (string)，必填，format date-time — 最近更新时间。
- `generationSource` (enum)，取值 `"manual"`、`"trace"` — 生成来源：`manual` 手动创建，`trace` 由 Trace 生成。
- `generationStatus` (enum)，取值 `"generating"`、`"failed"`、`"published"` — 生成状态：`generating` 生成中，`failed` 失败，`published` 已发布。
- `readOnly` (boolean) — 已接入的 Benchmark 和从 Trace 生成的评测集只读。
- `benchmark` (`BenchmarkDataset`)
  - `adapterKey` (string)，必填，范围 1 到 256 个字符
  - `evaluatorKey` (string)，必填，范围 1 到 256 个字符 — 评估器标识。
  - `displayName` (string)，必填 — 显示名称。
  - `status` (string)，必填 — 状态。
  - `mixedAgentTimeouts` (boolean) — 数据集的任务或步骤在应用 600 秒兜底后具有不同的 Agent 执行时限。
  - `uniformAgentTimeoutSeconds` (number)，最小 0 — Harbor 数据集所有 Task 和步骤的有效 Agent 时限相同时返回，单位为秒。任务和步骤均未声明时按 600 秒计算。
  - `supportsAdditionalEvaluators` (boolean) — 该 Benchmark 是否允许在官方评估器之外选用其他评估器。未返回时表示不支持。
  - `profileKey` (string)，范围 1 到 256 个字符
  - `presentation` (`BenchmarkPresentation`)
    - `execution` (object) — 用例对应的执行信息。
      - `notice` (string) — 提示信息。
    - `evaluator` (object) — 评估器引用，由标识和版本组成。
      - `displayName` (string)，必填 — 显示名称。
      - `description` (string)，必填 — 说明。
      - `runMode` (string)，必填 — 评估器的运行模式。
      - `outputDescription` (string)，必填 — 评估器输出的说明。
    - `caseTable` (object)，必填 — 用例表格的列配置。
      - `searchPaths` (array of string)，必填 — 用例表格中可搜索的字段路径列表。
      - `searchPlaceholder` (string) — 搜索框的占位文本。
      - `columns` (array of `BenchmarkColumn`)，必填
    - `referencePanel` (object) — 参考信息面板的配置。
      - `title` (string)，必填 — 标题。
      - `description` (string)，必填 — 说明。
      - `columns` (array of `BenchmarkColumn`)
    - `result` (object)
      - `primaryMetric` (object)，必填 — 主要指标。
    - `artifacts` (array of object) — 制品展示配置列表。
      - 每一项：
        - `source` (enum)，必填，取值 `"submission"`、`"evidence"` — 来源。
        - `name` (string) — 名称。
        - `kind` (string) — 制品类别。
        - `label` (string)，必填 — 显示名称。
        - `order` (integer)，必填，最小 0 — 排序序号。
- `itemsView` (enum)，取值 `true` — 是否以内嵌用例形式返回，固定为 `true`。
- `revisions` (array of string) — 从新到旧的已发布版本号。
- `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，必填，最大 50 项 — 字段定义列表。
- `cases` (array of [DatasetCase](#datasetcase评测用例对象) 或 `BenchmarkDatasetCase`)，必填，最大 100000 项 — 用例列表。

## GeneratedDatasetMetadata（生成评测集元数据对象）

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。"
}
```

### 属性

- `name` (string)，必填，范围 1 到 50 个字符 — 评测集名称。
- `description` (string)，最大 200 个字符 — 评测集说明。

## DatasetDraftView（评测集草稿视图对象）

```json
{
  "draft": {
    "baseRevision": "3",
    "revision": "3",
    "content": {
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "targetAgent": "order-agent",
      "targetSkill": "order-routing",
      "tags": [
        "v3"
      ]
    }
  }
}
```

### 属性

- `draft` (object)，必填，可为 null — 当前草稿；没有草稿时为 `null`。
  - `baseRevision` (string)，必填 — 草稿所基于的版本号。
  - `revision` (string)，必填 — 版本号，从 1 开始递增。
  - `content` (`DatasetDraft`)，必填 — 内容。
    - `name` (string)，必填，最大 100 个字符 — 名称。
    - `description` (string)，最大 2000 个字符 — 说明。
    - `targetAgent` (string)，最大 128 个字符 — 目标 Agent 名称。
    - `targetSkill` (string)，最大 128 个字符 — 目标 Skill 名称。
    - `tags` (array of string)，最大 40 项 — 标签列表。
    - `datasetKind` (enum)，取值 `"ideal_output"`、`"trajectory"`、`"reliability"` — 可靠性用例须在 values.fault_injection_type 提供故障模式 ID，可依模式目录提供 submode 和参数。模式目录见 GET /v1/platform/reliability/fault-modes。
    - `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，最大 50 项 — 字段定义列表。
    - `cases` (array of [DatasetCase](#datasetcase评测用例对象))，最大 100000 项 — 普通评测集最多 100000 项，可靠性评测集最多 2000 项。

## 端点

### 列出当前用户的评测集

`GET /v1/projects/{projectId}/evaluation/datasets`

列出当前用户的评测集。

#### 参数

- `projectId` (string)，路径，必填，最大 128 个字符 — 项目编号。
- `includeGeneration` (enum)，查询，取值 `"0"`、`"1"` — 包含生成中和生成失败的 Trace 评测集。
- `cursor` (string)，查询，format uuid — 分页游标；首页省略。
- `limit` (integer)，查询，范围 1 到 100，默认 `50` — 返回的最大条数。

#### 返回

- `200` — 按评测集 ID 分页返回最新版本摘要
  返回一个 [DatasetPage](#datasetpage评测集分页对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 参数格式错误
  - `401` — 凭据无效
  - `403` — 无访问权限

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets?includeGeneration=1&cursor=0d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6a&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 创建理想输出、轨迹或可靠性评测集

`POST /v1/projects/{projectId}/evaluation/datasets`

在同一事务保存版本和操作回执。同键同内容重复提交返回原结果。可靠性用例按当前部署的故障模式目录校验。

#### 参数

- `projectId` (string)，路径，必填，最大 128 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，由可见字符组成 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `name` (string)，必填，最大 100 个字符 — 名称。
  - `description` (string)，最大 2000 个字符 — 说明。
  - `targetAgent` (string)，最大 128 个字符 — 目标 Agent 名称。
  - `targetSkill` (string)，最大 128 个字符 — 目标 Skill 名称。
  - `tags` (array of string)，最大 40 项 — 标签列表。
  - `datasetKind` (enum)，取值 `"ideal_output"`、`"trajectory"`、`"reliability"` — 可靠性用例须在 values.fault_injection_type 提供故障模式 ID，可依模式目录提供 submode 和参数。模式目录见 GET /v1/platform/reliability/fault-modes。
  - `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，最大 50 项 — 字段定义列表。
  - `cases` (array of [DatasetCase](#datasetcase评测用例对象))，最大 100000 项 — 普通评测集最多 100000 项，可靠性评测集最多 2000 项。

#### 返回

- `201` — 已保存的初始版本
  - 响应头 `ETag` (string) — 此版本的标识，可作为保存编辑时的 If-Match。
  返回一个 [DatasetVersion](#datasetversion评测集版本对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 参数格式错误
  - `401` — 凭据无效
  - `403` — 无访问权限
  - `409` — 操作编号已用于不同请求或版本已更新
  - `413` — 数据超过 2 MiB
  - `415` — 需要未压缩 JSON
  - `422` — 评测集定义无效、JSONL 的某行或字段校验失败，或可靠性用例触发 DATASET_FAULT_MODE_REQUIRED、DATASET_FAULT_MODE_UNKNOWN、DATASET_FAULT_SUBMODE_INVALID、DATASET_FAULT_PARAMETER_INVALID。
  - `503` — 故障模式目录不可用（DATASET_FAULT_REGISTRY_UNAVAILABLE）。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "targetAgent": "order-agent",
    "targetSkill": "order-routing",
    "tags": [
      "v3"
    ]
  }'
```

响应：

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "targetAgent": "order-agent",
  "targetSkill": "order-routing",
  "tags": [
    "v3"
  ],
  "datasetKind": "ideal_output",
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "caseCount": 0,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ],
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "tags": [
        "v3"
      ],
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```

### 读取评测集详情

`GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}`

读取评测集详情。

#### 参数

- `projectId` (string)，路径，必填，最大 128 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。
- `view` (enum)，查询，取值 `"items"` — 列表预览仅截取轨迹前 600 个字符，同时返回可访问的版本号。编辑时应读取完整版本。
- `revision` (string)，查询，匹配 `^([1-9][0-9]{0,18}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$` — 评测集版本号。

#### 返回

- `200` — 最新版本或指定历史版本，包含字段与 Case
  - 响应头 `ETag` (string) — 此版本的标识，可作为保存编辑时的 If-Match。
  返回一个 [DatasetVersion](#datasetversion评测集版本对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 参数格式错误
  - `401` — 凭据无效
  - `403` — 无访问权限
  - `404` — 评测集或版本不存在

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e?view=items&revision=3"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "targetAgent": "order-agent",
  "targetSkill": "order-routing",
  "tags": [
    "v3"
  ],
  "datasetKind": "ideal_output",
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "caseCount": 0,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ],
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "tags": [
        "v3"
      ],
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```

### 保存评测集的新版本

`PATCH /v1/projects/{projectId}/evaluation/datasets/{datasetId}`

提交完整的可编辑评测集文档，并通过 If-Match 指明编辑所基于的版本。编辑器读取目前版本、在界面修改所需字段，再提交完整内容和 If-Match，未改字段保留。可靠性用例按当前部署的故障模式目录校验，目录不可用返回 DATASET_FAULT_REGISTRY_UNAVAILABLE（503）。view=metadata 时仅允许修改已发布 Trace 数据集的名称与描述，保留用例、字段和生成任务记录。

#### 参数

- `projectId` (string)，路径，必填，最大 128 个字符 — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。
- `view` (enum)，查询，取值 `"metadata"` — 传 metadata 时提交 GeneratedDatasetMetadata。省略时提交完整 DatasetDraft。
- `Idempotency-Key` (string)，请求头，必填，由可见字符组成 — 幂等键。相同请求重复提交时使用相同的值。
- `If-Match` (string)，请求头，必填，匹配 `^"[1-9][0-9]{0,18}"$` — 基准版本，用于检测并发修改；版本不一致时返回 409。
- 请求体（JSON，必填）：
  - 包含 `name`：
    - `name` (string)，必填，最大 100 个字符 — 名称。
    - `description` (string)，最大 2000 个字符 — 说明。
    - `targetAgent` (string)，最大 128 个字符 — 目标 Agent 名称。
    - `targetSkill` (string)，最大 128 个字符 — 目标 Skill 名称。
    - `tags` (array of string)，最大 40 项 — 标签列表。
    - `datasetKind` (enum)，取值 `"ideal_output"`、`"trajectory"`、`"reliability"` — 可靠性用例须在 values.fault_injection_type 提供故障模式 ID，可依模式目录提供 submode 和参数。模式目录见 GET /v1/platform/reliability/fault-modes。
    - `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，最大 50 项 — 字段定义列表。
    - `cases` (array of [DatasetCase](#datasetcase评测用例对象))，最大 100000 项 — 普通评测集最多 100000 项，可靠性评测集最多 2000 项。
  - 或 包含 `name`：
    - `name` (string)，必填，范围 1 到 50 个字符 — 评测集名称。
    - `description` (string)，最大 200 个字符 — 评测集说明。

#### 返回

- `200` — 新版本。同键同内容重试返回原版本。
  - 响应头 `ETag` (string) — 此版本的标识，可作为保存编辑时的 If-Match。
  返回一个 [DatasetVersion](#datasetversion评测集版本对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 参数格式错误
  - `401` — 凭据无效
  - `403` — 无访问权限
  - `404` — 评测集不存在
  - `409` — 操作编号已用于不同请求或版本已更新
  - `413` — 数据超过 2 MiB
  - `415` — 需要未压缩 JSON
  - `422` — 评测集定义无效，或可靠性用例触发 DATASET_FAULT_MODE_REQUIRED、DATASET_FAULT_MODE_UNKNOWN、DATASET_FAULT_SUBMODE_INVALID、DATASET_FAULT_PARAMETER_INVALID。
  - `503` — 故障模式目录不可用（DATASET_FAULT_REGISTRY_UNAVAILABLE）。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e?view=metadata"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -H "If-Match: "3""
  -d '{
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "targetAgent": "order-agent",
    "targetSkill": "order-routing",
    "tags": [
      "v3"
    ]
  }'
```

响应：

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "targetAgent": "order-agent",
  "targetSkill": "order-routing",
  "tags": [
    "v3"
  ],
  "datasetKind": "ideal_output",
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "caseCount": 0,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ],
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "tags": [
        "v3"
      ],
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```

### 读取数据集草稿

`GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft`

读取数据集草稿。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。

#### 返回

- `200` — 当前草稿，未创建时 draft 为 null。
  返回一个 [DatasetDraftView](#datasetdraftview评测集草稿视图对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/draft"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "draft": {
    "baseRevision": "3",
    "revision": "3",
    "content": {
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "targetAgent": "order-agent",
      "targetSkill": "order-routing",
      "tags": [
        "v3"
      ]
    }
  }
}
```

### 暂存数据集编辑

`PUT /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft`

暂存数据集编辑。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。
- `If-Match` (string)，请求头，必填，匹配 `^"[A-Za-z0-9_-]{1,128}"$` — 草稿版本，首次写入时为 "0"。
- `Idempotency-Key` (string)，请求头，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `baseRevision` (string)，必填，匹配 `^[1-9][0-9]*$` — 编辑所基于的草稿版本号。
  - `content` (`DatasetDraft`)，必填 — 内容。
    - `name` (string)，必填，最大 100 个字符 — 名称。
    - `description` (string)，最大 2000 个字符 — 说明。
    - `targetAgent` (string)，最大 128 个字符 — 目标 Agent 名称。
    - `targetSkill` (string)，最大 128 个字符 — 目标 Skill 名称。
    - `tags` (array of string)，最大 40 项 — 标签列表。
    - `datasetKind` (enum)，取值 `"ideal_output"`、`"trajectory"`、`"reliability"` — 可靠性用例须在 values.fault_injection_type 提供故障模式 ID，可依模式目录提供 submode 和参数。模式目录见 GET /v1/platform/reliability/fault-modes。
    - `fields` (array of [DatasetField](common.md#datasetfield评测集字段对象))，最大 50 项 — 字段定义列表。
    - `cases` (array of [DatasetCase](#datasetcase评测用例对象))，最大 100000 项 — 普通评测集最多 100000 项，可靠性评测集最多 2000 项。

#### 返回

- `200` — 当前草稿，未创建时 draft 为 null。
  返回一个 [DatasetDraftView](#datasetdraftview评测集草稿视图对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/draft"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "If-Match: "0""
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "baseRevision": "3",
    "content": {
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "targetAgent": "order-agent",
      "targetSkill": "order-routing",
      "tags": [
        "v3"
      ]
    }
  }'
```

响应：

```json
{
  "draft": {
    "baseRevision": "3",
    "revision": "3",
    "content": {
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "targetAgent": "order-agent",
      "targetSkill": "order-routing",
      "tags": [
        "v3"
      ]
    }
  }
}
```

### 放弃数据集草稿

`DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft`

放弃数据集草稿。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。
- `If-Match` (string)，请求头，必填，匹配 `^"[A-Za-z0-9_-]{1,128}"$` — 草稿版本，首次写入时为 "0"。

#### 返回

- `204` — 已清除草稿
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 发布草稿为新版本

`POST /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft/publish`

发布草稿为新版本。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `datasetId` (string)，路径，必填，format uuid — 评测集编号。
- `If-Match` (string)，请求头，必填，匹配 `^"[A-Za-z0-9_-]{1,128}"$` — 草稿版本，首次写入时为 "0"。
- `Idempotency-Key` (string)，请求头，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `200` — 已发布的不可变数据集版本
  返回一个 [DatasetVersion](#datasetversion评测集版本对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/datasets/6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/draft/publish"
  -H "Authorization: Bearer <项目令牌>"
  -H "If-Match: "0""
  -H "Idempotency-Key: idem-key-1"
```

响应：

```json
{
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "targetAgent": "order-agent",
  "targetSkill": "order-routing",
  "tags": [
    "v3"
  ],
  "datasetKind": "ideal_output",
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "caseCount": 0,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "fields": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "text"
    }
  ],
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "tags": [
        "v3"
      ],
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```
