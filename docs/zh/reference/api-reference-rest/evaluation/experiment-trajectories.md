# 实验轨迹评分

## ExperimentSubmission（实验提交回执对象）

```json
{
  "success": true,
  "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
}
```

### 属性

- `success` (enum)，必填，取值 `true` — 提交是否成功。
- `experimentId` (string)，必填，最小 1 个字符 — 实验编号。

## 端点

### 读取实验轨迹批次

`GET /v1/projects/{projectId}/evaluation/experiments/eval-runs`

显示以实验为后端的轨迹评测批次及聚合统计。普通实验结果通过实验详情查看。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `scope` (string)，查询 — 批次用途，例如 skill-case-analysis。
- `skillName` (string)，查询，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，查询，最小 0 — Skill 版本。
- `includeRunId` (string)，查询，最小 1 个字符 — 在可见范围内额外返回指定批次。
- `excludeGrayscale` (boolean)，查询，默认 `false` — 排除灰度 A/B 批次。
- `limit` (integer)，查询，范围 1 到 50，默认 `50` — 返回的最大条数。
- `offset` (integer)，查询，最小 0，默认 `0` — 按当前筛选结果跳过的批次数。

#### 返回

- `200` — 读取实验轨迹批次
  返回一个 [RunList](common.md#runlist轨迹评测运行列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/eval-runs?scope=skill-case-analysis&skillName=order-routing&skillVersion=3&includeRunId=run-1&excludeGrayscale=False&limit=50&offset=0"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "runs": [
    {
      "runId": "run-1",
      "taskTitle": "订单路由超时测试",
      "taskDescription": "验证工具超时后的恢复能力。",
      "skillName": "order-routing",
      "skillVersion": 3,
      "evaluatorIds": [
        "ev-1"
      ],
      "watchedAgent": "order-agent",
      "source": "standalone",
      "traceCount": 0,
      "doneCount": 0,
      "runningCount": 0,
      "failedCount": 0,
      "avgScore": 0,
      "createdAt": "2026-05-12T09:00:00.000Z"
    }
  ],
  "hasMore": true,
  "nextOffset": 0
}
```

### 读取实验轨迹结果

`GET /v1/projects/{projectId}/evaluation/experiments/eval-results`

可按 runId、taskId 或 executionId 筛选。按用例聚合多个评估器的结果，生效分使用人工改分优先。定位某次执行时可以传 executionId 和 limit=1。各评估器的明细通过实验用例详情查看。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `runId` (string)，查询，最小 1 个字符 — 批次 ID。实验批次使用 experimentId。
- `taskId` (string)，查询，最小 1 个字符 — 已归档的 Agent 执行任务 ID。
- `executionId` (string)，查询，最小 1 个字符 — 已归档的主执行或子执行 ID。旧记录仅以同一个执行编号作为任务 ID 时也可匹配。
- `limit` (integer)，查询，范围 1 到 500，默认 `500` — 返回的最大条数。

#### 返回

- `200` — 读取实验轨迹结果
  返回一个 [ResultList](common.md#resultlist轨迹评分结果列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/eval-results?runId=run-1&taskId=task-1&executionId=exec-1&limit=500"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "results": [
    {
      "id": "1",
      "evaluatorRunId": "eval-run-1",
      "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
      "caseId": "case-1",
      "executionId": "exec-1",
      "taskId": "task-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "status": "done",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 新建实验或追加已执行 Trace 评分

`POST /v1/projects/{projectId}/evaluation/experiments/eval-traces`

只创建批次时返回 201。评分请求同步登记对应实验用例及结果后返回 202，随后执行选中的评估器。提供 experimentId 时向已有批次追加。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 同一请求失败后重试时复用。
- 请求体（JSON，必填）：
  - `taskTitle` (string)，必填，范围 1 到 120 个字符 — 任务标题。
  - `taskDescription` (string)，最大 500 个字符 — 任务说明。
  - `skillName` (string) — 与 skillVersion 一并提供时将批次关联到具体 Skill 版本。
  - `skillVersion` (integer)，最小 0 — Skill 版本号。
  - `evaluators` (array of string)，必填，最小 1 项 — 评估器列表。
  - `input` (`TraceInput` 或 `PairInput` 或 `CreateEmptyExperiment`)，必填 — 输入内容。
  - `experimentId` (string) — 可选的已有批次 ID。

#### 返回

- `201` — 新建实验或追加已执行 Trace 评分
  返回一个 [ExperimentSubmission](#experimentsubmission实验提交回执对象) 对象。
- `202` — 新建实验或追加已执行 Trace 评分
  返回一个 [ExperimentSubmission](#experimentsubmission实验提交回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 状态冲突或数据版本不一致

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/eval-traces"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "taskTitle": "订单路由超时测试",
    "taskDescription": "验证工具超时后的恢复能力。",
    "skillName": "order-routing",
    "skillVersion": 3,
    "evaluators": [
      "task-completion"
    ],
    "input": {
      "mode": "traces",
      "taskIds": [
        "task-1"
      ]
    },
    "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
  }'
```

响应：

```json
{
  "success": true,
  "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
}
```
