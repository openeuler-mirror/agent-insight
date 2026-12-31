# 独立轨迹评测

## RunDeletion（轨迹评测删除结果对象）

```json
{
  "deletedResults": 0,
  "deletedEvaluations": 0,
  "deletedSkillIssues": 0
}
```

### 属性

- `deletedResults` (integer)，必填，最小 0 — 删除的结果数。
- `deletedEvaluations` (integer)，必填，最小 0 — 删除的评估数。
- `deletedSkillIssues` (integer)，必填，最小 0 — 删除的 Skill 问题数。

## ResultDeletion（轨迹评分删除结果对象）

```json
{
  "deleted": 0
}
```

### 属性

- `deleted` (integer)，必填，最小 0 — 是否已删除。

## IndependentSubmission（独立提交回执对象）

```json
{
  "success": true,
  "evaluatorRunId": "eval-run-1"
}
```

### 属性

- `success` (enum)，必填，取值 `true` — 是否成功。
- `evaluatorRunId` (string)，必填，最小 1 个字符 — 评估运行编号。

## WatchResult（自动观测设置结果对象）

```json
{
  "success": true,
  "evaluatorRunId": "eval-run-1",
  "autoWatch": true,
  "watchedAgent": "order-agent"
}
```

### 属性

- `success` (enum)，必填，取值 `true` — 设置是否成功。
- `evaluatorRunId` (string)，必填，最小 1 个字符 — 评估运行编号。
- `autoWatch` (boolean)，必填 — 是否已开启自动监听。
- `watchedAgent` (string)，必填 — 监听的 Agent 名称。

## StopResult（终止评测结果对象）

```json
{
  "ok": true,
  "cancelledEvalRows": 0,
  "abortedEvalRuns": 0,
  "abortedBatchRuns": 0,
  "resetCases": 0,
  "killedOpencode": 0
}
```

### 属性

- `ok` (enum)，必填，取值 `true` — 是否正常。
- `cancelledEvalRows` (integer)，必填，最小 0 — 取消的评估行数。
- `abortedEvalRuns` (integer)，必填，最小 0 — 中止的评估运行数。
- `abortedBatchRuns` (integer)，必填，最小 0 — 中止的批量运行数。
- `resetCases` (integer)，必填，最小 0 — 重置的用例数。
- `killedOpencode` (integer)，必填，最小 0 — 终止的 OpenCode 进程数。

## 端点

### 读取独立轨迹批次

`GET /v1/projects/{projectId}/evaluation/trajectory/runs`

按当前登录身份筛选本项目的独立轨迹批次和统计。支持只查自动观测批次和按用例查看最近评测。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `scope` (string)，查询 — 批次用途，例如 skill-case-analysis。
- `skillName` (string)，查询，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，查询，最小 0 — Skill 版本。
- `includeRunId` (string)，查询，最小 1 个字符 — 在可见范围内额外返回指定批次。
- `excludeGrayscale` (boolean)，查询，默认 `false` — 排除灰度 A/B 批次。
- `limit` (integer)，查询，范围 1 到 50，默认 `50` — 返回的最大条数。
- `offset` (integer)，查询，最小 0，默认 `0` — 按当前筛选结果跳过的批次数。
- `autoWatchOnly` (boolean)，查询，默认 `false` — 只返回已开启自动监听的批次。
- `latestByCase` (boolean)，查询，默认 `false` — 每个匹配用例仅保留最近一次评测。

#### 返回

- `200` — 读取独立轨迹批次
  返回一个 [RunList](common.md#runlist轨迹评测运行列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/trajectory/runs?scope=skill-case-analysis&skillName=order-routing&skillVersion=3&includeRunId=run-1&excludeGrayscale=False&limit=50&offset=0&autoWatchOnly=False&latestByCase=False"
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

### 删除独立轨迹批次

`DELETE /v1/projects/{projectId}/evaluation/trajectory/runs`

批次有正在运行或待运行结果时拒绝删除。删除批次关联的轨迹评测、结果评测和归因条目，保留归档 Trace。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `runId` (string)，查询，必填，最小 1 个字符 — 运行编号。

#### 返回

- `200` — 删除独立轨迹批次
  返回一个 [RunDeletion](#rundeletion轨迹评测删除结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 状态冲突或数据版本不一致

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/trajectory/runs?runId=run-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deletedResults": 0,
  "deletedEvaluations": 0,
  "deletedSkillIssues": 0
}
```

### 读取独立轨迹评分结果

`GET /v1/projects/{projectId}/evaluation/trajectory/results`

按批次、任务、执行记录或评测集筛选当前身份有权查看的评分结果。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `runId` (string)，查询，最小 1 个字符 — 批次 ID。实验批次使用 experimentId。
- `taskId` (string)，查询，最小 1 个字符 — 已归档的 Agent 执行任务 ID。
- `limit` (integer)，查询，范围 1 到 500，默认 `500` — 返回的最大条数。
- `datasetId` (string)，查询，最小 1 个字符 — 评测集编号。
- `executionId` (string)，查询，最小 1 个字符 — 执行编号。
- `latestByCase` (boolean)，查询，默认 `false` — 每个匹配用例仅保留最近一次评测。

#### 返回

- `200` — 读取独立轨迹评分结果
  返回一个 [ResultList](common.md#resultlist轨迹评分结果列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/trajectory/results?runId=run-1&taskId=task-1&limit=500&datasetId=6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&executionId=exec-1&latestByCase=False"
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

### 移除独立轨迹评分结果

`DELETE /v1/projects/{projectId}/evaluation/trajectory/results`

至少提供 resultId 或 taskId。提供 resultId 时只删除该结果。按 taskId 删除时可用 runId 将范围限定在一个批次。存在待运行或运行中结果时拒绝。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `runId` (string)，查询，最小 1 个字符 — 运行编号。
- `resultId` (string)，查询，最小 1 个字符 — 结果编号。
- `taskId` (string)，查询，最小 1 个字符 — 任务编号。

#### 返回

- `200` — 移除独立轨迹评分结果
  返回一个 [ResultDeletion](#resultdeletion轨迹评分删除结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 状态冲突或数据版本不一致

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/trajectory/results?runId=run-1&resultId=result-1&taskId=task-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deleted": 0
}
```

### 新建或追加独立轨迹评测

`POST /v1/projects/{projectId}/evaluation/trajectory/run`

提供 evaluatorRunId 时向已有批次追加，沿用存下的评估器和配置。新建批次可选传已归档任务、用例配对或只创建批次。只创建时返回 201，接受评分任务时返回 202。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 同一请求失败后重试时复用。
- 请求体（JSON，必填）：
  - `taskTitle` (string)，必填，范围 1 到 120 个字符 — 任务标题。
  - `taskDescription` (string)，最大 500 个字符 — 任务说明。
  - `skillName` (string) — 与 skillVersion 一并提供时将批次关联到具体 Skill 版本。
  - `skillVersion` (integer)，最小 0 — Skill 版本号。
  - `evaluators` (array of string)，必填，最小 1 项 — 评估器列表。
  - `input` (`TraceInput` 或 `IndependentPairInput` 或 `CreateEmptyRun`)，必填 — 输入内容。
  - `evaluatorRunId` (string) — 可选的已有批次 ID。

#### 返回

- `201` — 新建或追加独立轨迹评测
  返回一个 [IndependentSubmission](#independentsubmission独立提交回执对象) 对象。
- `202` — 新建或追加独立轨迹评测
  返回一个 [IndependentSubmission](#independentsubmission独立提交回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 状态冲突或数据版本不一致

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/trajectory/run"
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
    "evaluatorRunId": "eval-run-1"
  }'
```

响应：

```json
{
  "success": true,
  "evaluatorRunId": "eval-run-1"
}
```

### 设置独立批次自动观测

`PATCH /v1/projects/{projectId}/evaluation/trajectory/run`

开启后评测指定 Agent 新归档的 Trace。已有批次会使用预设或从已关联执行推断的 Agent，无有效 Agent 时拒绝开启。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `evaluatorRunId` (string)，必填，最小 1 个字符 — 评估运行编号。
  - `autoWatch` (boolean)，必填 — 是否已开启自动监听。

#### 返回

- `200` — 设置独立批次自动观测
  返回一个 [WatchResult](#watchresult自动观测设置结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 状态冲突或数据版本不一致

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/evaluation/trajectory/run"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "evaluatorRunId": "eval-run-1",
    "autoWatch": true
  }'
```

响应：

```json
{
  "success": true,
  "evaluatorRunId": "eval-run-1",
  "autoWatch": true,
  "watchedAgent": "order-agent"
}
```

### 终止当前操作者运行中的评测

`POST /v1/projects/{projectId}/evaluation/terminate-all`

按已认证操作者与项目筛选运行中的评测和批量任务并发出终止信号。影响多个批次；调用方须在交互界面确认。调用可以重试。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 终止当前操作者运行中的评测
  返回一个 [StopResult](#stopresult终止评测结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/terminate-all"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "ok": true,
  "cancelledEvalRows": 0,
  "abortedEvalRuns": 0,
  "abortedBatchRuns": 0,
  "resetCases": 0,
  "killedOpencode": 0
}
```

### 读取独立轨迹评分明细

`GET /v1/projects/{projectId}/evaluation/trajectory/results/{id}`

按结果 ID 返回维度分、工具和流程偏差、根因、详细错误以及自定义评估器输出。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `id` (string)，路径，必填，最小 1 个字符 — 结果编号。

#### 返回

- `200` — 读取独立轨迹评分明细
  返回一个 [Result](common.md#result轨迹评分结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/trajectory/results/result-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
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
```
