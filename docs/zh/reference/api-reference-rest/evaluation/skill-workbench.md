# Skill 评测工作台

## DatasetRef（评测集引用对象）

```json
{
  "id": "1",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 评测集编号。
- `revision` (string)，必填，最小 1 个字符 — 版本号，从 1 开始递增。
- `digest` (string)，必填，最小 1 个字符 — 内容摘要，格式为 `sha256:` 加 64 位十六进制。

## DatasetSummary（评测集摘要对象）

```json
{
  "id": "1",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "name": "订单路由评测",
  "caseCount": 0,
  "eligiblePresets": [
    "use-case"
  ]
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 评测集编号。
- `revision` (string)，必填，最小 1 个字符 — 版本号，从 1 开始递增。
- `digest` (string)，必填，最小 1 个字符 — 内容摘要，格式为 `sha256:` 加 64 位十六进制。
- `name` (string)，必填，最小 1 个字符 — 评测集名称。
- `caseCount` (integer)，必填，最小 0 — 用例数量。
- `datasetKind` (enum)，取值 `"ideal_output"`、`"benchmark"` — 评测集类型：`ideal_output` 理想输出，`benchmark` 接入的 Benchmark。
- `eligiblePresets` (array of enum)，必填 — 该评测集可用的实验预设列表。

## EvaluatorRef（评估器引用对象）

```json
{
  "key": "task-completion",
  "version": "1"
}
```

### 属性

- `key` (string)，必填，最小 1 个字符 — 评估器标识。
- `version` (string)，必填，最小 1 个字符 — 评估器版本号。

## ExperimentFinding（实验发现对象）

```json
{
  "id": "1",
  "title": "订单路由评测",
  "change": "超时后改为重试一次。",
  "category": "business",
  "caseIds": [
    "case-1"
  ]
}
```

### 属性

- `id` (string)，必填 — 发现编号。
- `title` (string)，必填，范围 1 到 180 个字符 — 发现标题。
- `change` (string)，必填，范围 1 到 1200 个字符 — 发现的行为变化。
- `basis` (string)，范围 1 到 1200 个字符 — 判定依据。
- `traceIds` (array of string) — 支撑该发现的 Trace 编号列表。
- `reviewedAt` (string)，format date-time — 复核时间。
- `category` (enum)，必填，取值 `"business"`、`"process"`、`"exception"`、`"trigger"` — 发现类别：`business` 业务，`process` 过程，`exception` 异常，`trigger` 触发。
- `caseIds` (array of string)，必填，最小 1 项 — 用例编号列表。

## TraceEvidence（Trace 证据引用对象）

```json
{
  "caseId": "case-1",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "revision": "3",
  "spanId": "0123456789abcdef"
}
```

### 属性

- `caseId` (string)，必填，最小 1 个字符 — 用例编号。
- `traceId` (string)，必填，最小 1 个字符 — Trace 编号。
- `revision` (string)，必填，最小 1 个字符 — 版本号，从 1 开始递增。
- `spanId` (string)，必填，最小 1 个字符 — Span 编号，16 位十六进制。
- `referenceOutput` (string)，范围 1 到 16384 个字符 — 该实验用例的参考答案。UTF-8 编码下不超过 16 KiB，保留换行。

## WorkbenchCatalog（评测工作台目录对象）

```json
{
  "datasets": [
    {
      "id": "1",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "name": "订单路由评测",
      "caseCount": 0,
      "eligiblePresets": [
        "use-case"
      ]
    }
  ],
  "experiments": [
    {
      "id": "1",
      "name": "订单路由评测",
      "preset": "use-case",
      "status": "completed",
      "caseCount": 0,
      "createdAt": "2026-05-12T09:00:00.000Z"
    }
  ],
  "versions": [],
  "executionTargets": [
    {
      "key": "task-completion",
      "version": "1",
      "platform": "opencode",
      "supportsSkillSnapshot": true,
      "supportsTriggerRouting": true,
      "models": [
        "new"
      ]
    }
  ],
  "evaluators": [
    {
      "key": "task-completion",
      "version": "1",
      "eligiblePresets": [
        "use-case"
      ]
    }
  ]
}
```

### 属性

- `reusableDraft` (`WorkbenchExperimentDraft`)
- `datasets` (array of [DatasetSummary](#datasetsummary评测集摘要对象))，必填 — 可用的评测集列表。
- `experiments` (array of `WorkbenchExperiment`)，必填 — 实验列表。
  - 每一项：
    - `review` (object) — 实验复核信息。
      - `failed` (integer)，必填，最小 0 — 未通过的用例数。
      - `findings` (array of [ExperimentFinding](#experimentfinding实验发现对象))，必填，最大 30 项 — 复核发现列表。
      - `agent` (string) — 复核时的 Agent 名称。
      - `host` (string) — 复核时的主机名。
      - `model` (string) — 复核时的模型。
      - `evaluators` (array of string)，必填 — 复核使用的评估器列表。
    - `id` (string)，必填，最小 1 个字符 — 编号。
    - `name` (string)，必填，最小 1 个字符 — 名称。
    - `preset` (enum)，必填，取值 `"trigger"`、`"use-case"`、`"skill-ab"`、`"retest"` — 实验预设：`use-case` 用例评测，`trigger` 触发评测，`skill-ab` Skill A/B 对比，`retest` 复测。
    - `status` (string)，必填，最小 1 个字符 — 状态。
    - `caseCount` (integer)，必填，最小 0 — 用例数量。
    - `createdAt` (string)，必填，format date-time — 创建时间。
    - `traceSource` (enum)，取值 `"existing"`、`"generate"` — Trace 来源：`existing` 使用已有 Trace，`generate` 重新生成。
    - `grayscaleTaskId` (string)，最小 1 个字符 — 关联的灰度任务编号。
- `versions` (array of integer)，必填 — 版本列表。
- `executionTargets` (array of object)，必填 — 执行目标列表。
  - 每一项：
    - `key` (string)，必填，最小 1 个字符 — 标识键。
    - `version` (string)，必填，最小 1 个字符 — 版本号。
    - `platform` (string)，必填，最小 1 个字符 — 运行平台标识，例如 `opencode`。
    - `supportsSkillSnapshot` (boolean)，必填 — 是否支持 Skill 快照。
    - `supportsTriggerRouting` (boolean)，必填 — 是否支持触发路由评测。
    - `maxConcurrency` (integer)，最小 1 — 执行端支持的最大并发用例数。
    - `maxTimeoutSeconds` (integer)，最小 1 — 执行端支持的单次用例最大超时，单位为秒。
    - `models` (array of string)，必填 — 可选模型列表。
    - `parameterDefinitions` (array of [RuntimeDefinition](common.md#runtimedefinition运行时定义对象)) — 运行时参数定义列表。
- `evaluatorOptionsSupported` (boolean) — 是否可提交评估器自定义参数和重试设置。
- `evaluators` (array of object)，必填 — 评估器列表。

## CreatedWorkbenchExperiment（已创建工作台实验对象）

```json
{
  "experiment": {
    "id": "1",
    "name": "订单路由评测",
    "preset": "use-case",
    "status": "completed",
    "caseCount": 0,
    "createdAt": "2026-05-12T09:00:00.000Z"
  },
  "selectedCaseIds": [
    "case-1"
  ]
}
```

### 属性

- `experiment` (`WorkbenchExperiment`)，必填
  - `review` (object) — 实验复核信息。
    - `failed` (integer)，必填，最小 0 — 未通过的用例数。
    - `findings` (array of [ExperimentFinding](#experimentfinding实验发现对象))，必填，最大 30 项 — 复核发现列表。
    - `agent` (string) — 复核时的 Agent 名称。
    - `host` (string) — 复核时的主机名。
    - `model` (string) — 复核时的模型。
    - `evaluators` (array of string)，必填 — 复核使用的评估器列表。
  - `id` (string)，必填，最小 1 个字符 — 编号。
  - `name` (string)，必填，最小 1 个字符 — 名称。
  - `preset` (enum)，必填，取值 `"trigger"`、`"use-case"`、`"skill-ab"`、`"retest"` — 实验预设：`use-case` 用例评测，`trigger` 触发评测，`skill-ab` Skill A/B 对比，`retest` 复测。
  - `status` (string)，必填，最小 1 个字符 — 状态。
  - `caseCount` (integer)，必填，最小 0 — 用例数量。
  - `createdAt` (string)，必填，format date-time — 创建时间。
  - `traceSource` (enum)，取值 `"existing"`、`"generate"` — Trace 来源：`existing` 使用已有 Trace，`generate` 重新生成。
  - `grayscaleTaskId` (string)，最小 1 个字符 — 关联的灰度任务编号。
- `grayscaleTaskId` (string)，最小 1 个字符 — 关联的灰度任务编号。
- `selectedCaseIds` (array of string)，必填，最小 1 项 — 选中的用例编号列表。

## 端点

### 查看升级时终止的静态修复任务

`GET /v1/projects/{projectId}/optimization/skill-opt/sessions/{repairId}`

仅原项目、工作区和提交人可查询。只返回终止原因和重新发起指引，不返回历史文件或模型输入。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `repairId` (string)，路径，必填，匹配 `^wb-native-repair-[a-f0-9]{64}$` — 原 Skill 静态修复任务编号。

#### 返回

- `200` — 原任务已终止，不会自动重跑
  返回一个对象，字段如下：
    - `session` (object)，必填 — 被终止的修复任务信息。
      - `id` (string)，必填 — 任务编号。
      - `skillName` (string)，必填 — Skill 名称。
      - `baseVersion` (integer)，必填 — 任务所基于的 Skill 版本号。
      - `updatedAt` (string)，必填，format date-time — 最近更新时间。
      - `status` (enum)，必填，取值 `"optimization_cancelled"` — 任务状态，固定为 `optimization_cancelled`。
      - `cancellationReason` (enum)，必填，取值 `"WORKBENCH_REPAIR_RETIRED"` — 终止原因，固定为 `WORKBENCH_REPAIR_RETIRED`。
      - `title` (string)，必填 — 任务标题。
      - `messages` (array of object)，必填 — 任务终止前的消息列表。
        - 每一项：
          - `id` (string)，必填 — 消息编号。
          - `role` (enum)，必填，取值 `"agent"` — 消息角色，固定为 `agent`。
          - `content` (string)，必填 — 消息内容。
      - `iterations` (array of object)，必填，最大 0 项 — 迭代记录列表，固定为空数组。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 未找到当前用户因升级而终止的修复任务

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-opt/sessions/wb-native-repair-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "session": {
    "id": "1",
    "skillName": "order-routing",
    "baseVersion": 1,
    "updatedAt": "2026-05-12T09:10:00.000Z",
    "status": "optimization_cancelled",
    "cancellationReason": "WORKBENCH_REPAIR_RETIRED",
    "title": "订单路由评测",
    "messages": [
      {
        "id": "1",
        "role": "agent",
        "content": "检查订单路由规则"
      }
    ],
    "iterations": []
  }
}
```

### 列出正式 Skill 版本的实验及创建选项

`GET /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments`

可选 reuseFromExperimentId 用于读取本 Skill 版本的已有实验配置，以便调整并新建实验；返回 reusableDraft。沿用原评测集版本、Trace 版本、选中用例及运行配置。

联调模式：EVALUATION_WORKBENCH_MOCK=1；Skill 评测示例数据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，查询，必填，最小 0 — Skill 版本号。
- `reuseFromExperimentId` (string)，查询，最小 1 个字符 — 沿用其配置的实验编号。

#### 返回

- `200` — 请求成功
  返回一个 [WorkbenchCatalog](#workbenchcatalog评测工作台目录对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/skill-workbench/skills/order-routing/experiments?version=3&reuseFromExperimentId=7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "datasets": [
    {
      "id": "1",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "name": "订单路由评测",
      "caseCount": 0,
      "eligiblePresets": [
        "use-case"
      ]
    }
  ],
  "experiments": [
    {
      "id": "1",
      "name": "订单路由评测",
      "preset": "use-case",
      "status": "completed",
      "caseCount": 0,
      "createdAt": "2026-05-12T09:00:00.000Z"
    }
  ],
  "versions": [],
  "executionTargets": [
    {
      "key": "task-completion",
      "version": "1",
      "platform": "opencode",
      "supportsSkillSnapshot": true,
      "supportsTriggerRouting": true,
      "models": [
        "new"
      ]
    }
  ],
  "evaluators": [
    {
      "key": "task-completion",
      "version": "1",
      "eligiblePresets": [
        "use-case"
      ]
    }
  ]
}
```

### 为正式 Skill 版本创建实验

`POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments`

根据实验类型校验版本、评测集和评估器。触发分析须指定支持触发路由的目标和模型。两个 A/B 组均启用时必须使用不同 Skill 版本。A/B 可将已有 Trace 的输入和输出保存为固定用例和参考答案，由实验运行接口启动并分别执行各组。

联调模式：EVALUATION_WORKBENCH_MOCK=1；用例评测选择已有 Trace 时支持 watchMode。每个持续评测实验至多收到一条模拟 Trace。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `disableSkill` (boolean) — 在支持隔离执行的设备上停用目标 Skill，保留其余实验配置。
  - `version` (integer)，必填，最小 0 — Skill 版本号，允许初始版本 0。
  - `name` (string)，最大 120 个字符 — 名称。
  - `preset` (enum)，必填，取值 `"trigger"`、`"use-case"`、`"skill-ab"` — 实验预设：`use-case` 用例评测，`trigger` 触发评测，`skill-ab` Skill A/B 对比，`retest` 复测。
  - `dataset` ([DatasetRef](#datasetref评测集引用对象))
  - `caseIds` (array of string)，最小 1 项 — 用例编号列表。
  - `evaluators` (array of [EvaluatorRef](#evaluatorref评估器引用对象)) — 评估器列表。
  - `compareVersion` (integer)，最小 0 — Skill 版本号，允许初始版本 0。
  - `versionAEnabled` (boolean) — A 组是否启用。
  - `versionBEnabled` (boolean) — B 组是否启用。
  - `evaluatorConfigs` (`EvaluatorConfigs`)
    - `preset-text-exact-match` (object)
      - `caseSensitive` (boolean)
      - `punctuationInsensitive` (boolean)
      - `whitespaceNormalization` (boolean)
      - `widthNormalization` (boolean)
      - `multiCandidateScoring` (enum)，取值 `"any"`、`"fraction"`
    - `preset-text-entity-f1` (object)
      - `caseSensitive` (boolean)
      - `whitespaceNormalization` (boolean)
      - `widthNormalization` (boolean)
      - `matchMode` (enum)，取值 `"exact"`、`"fuzzy"`、`"substring"`
      - `fuzzyThreshold` (integer)，范围 0 到 100
    - `preset-similarity-text` (object)
      - `threshold` (number)，范围 0 到 100 — 阈值。
  - `evaluatorExecutionConfig` (`EvaluatorExecutionConfig`)
    - `mode` (enum)，必填，取值 `"system"`、`"uniform"` — 模式。
    - `uniform` (`EvaluatorAttemptOptions`)
      - `attemptTimeoutSeconds` (integer)，必填，范围 30 到 3600
      - `maxRetries` (integer)，必填，范围 0 到 3
    - `overrides` (object，值为 `EvaluatorAttemptOptions`)，必填
      - 每一项：
        - `attemptTimeoutSeconds` (integer)，必填，范围 30 到 3600
        - `maxRetries` (integer)，必填，范围 0 到 3

#### 返回

- `201` — 实验已创建
  返回一个 [CreatedWorkbenchExperiment](#createdworkbenchexperiment已创建工作台实验对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-workbench/skills/order-routing/experiments"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "version": 0,
    "name": "订单路由评测",
    "preset": "use-case",
    "caseIds": [
      "case-1"
    ],
    "traceSource": "existing",
    "evidence": [
      {
        "caseId": "case-1",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "revision": "3",
        "spanId": "0123456789abcdef"
      }
    ]
  }'
```

响应：

```json
{
  "experiment": {
    "id": "1",
    "name": "订单路由评测",
    "preset": "use-case",
    "status": "completed",
    "caseCount": 0,
    "createdAt": "2026-05-12T09:00:00.000Z"
  },
  "selectedCaseIds": [
    "case-1"
  ]
}
```

### 生成并保存 Skill 触发分析评测集

`POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/trigger-datasets`

返回已保存的评测集版本及摘要。生成用例必须同时覆盖应触发和不应触发，使用布尔字段 should_trigger 标注。

联调模式：EVALUATION_WORKBENCH_MOCK=1；Skill 评测示例数据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `skillVersion` (integer)，最小 1 — 生成样本所用的 Skill 版本。省略时使用当前启用版本。
  - `datasetName` (string)，范围 1 到 50 个字符 — 评测集名称，省略时按 Skill 名称生成
  - `modelConfigId` (string)，最小 1 个字符 — 模型配置编号。

#### 返回

- `201` — 触发评测集已保存
  返回一个对象，字段如下：
    - `dataset` ([DatasetSummary](#datasetsummary评测集摘要对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-workbench/skills/order-routing/trigger-datasets"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "skillVersion": 3,
    "modelConfigId": "mcfg-1"
  }'
```

响应：

```json
{
  "dataset": {
    "id": "1",
    "revision": "3",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "name": "订单路由评测",
    "caseCount": 0,
    "eligiblePresets": [
      "use-case"
    ]
  }
}
```
