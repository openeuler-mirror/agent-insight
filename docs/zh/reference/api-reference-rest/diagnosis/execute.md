# 调试执行

用临时输入运行一次 Agent，得到输出、耗时和产生的执行记录。任务按 `status` 分为排队、执行中、完成和失败几种形态。

## DebugJob（调试执行任务对象）

```json
{
  "status": "completed",
  "output": "订单 A-1024 已发货，预计明天送达。",
  "timeCost": "4.2s",
  "tokenUsage": 1830,
  "sessionId": "session-88",
  "executionId": "execution-31",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

### 属性

- `status` 为 `"queued"` 或 `"running"`：
  - `status` (enum)，必填，取值 `"queued"`、`"running"` — 任务状态，为 `queued`（排队中）或 `running`（执行中）；此时仅包含 `status` 字段。
- 或 `status` 为 `"completed"`：
  - `status` (enum)，必填，取值 `"completed"` — 任务状态，固定为 `completed`（已完成）。
  - `output` (string)，必填 — 模型输出，仅在 `completed` 时存在。
  - `timeCost` (string) — 耗时。
  - `tokenUsage` (integer)，最小 0 — 消耗的 Token 数。
  - `sessionId` (string)，最小 1 个字符 — 本次执行产生的会话编号，可用于跳转至观测页面。
  - `executionId` (string)，最小 1 个字符 — 本次执行产生的执行编号，可用于跳转至观测页面。
  - `traceId` (string)，最小 1 个字符 — 本次执行产生的 Trace 编号，可用于跳转至观测页面。
- 或 `status` 为 `"failed"`：
  - `status` (enum)，必填，取值 `"failed"` — 任务状态，固定为 `failed`（已失败）。
  - `error` ([ApiError](../conventions.md#apierror错误对象))，必填 — 失败原因，`failed` 时存在。

## 端点

### 提交调试执行

`POST /v1/projects/{projectId}/diagnosis/execute`

使用平台配置的 Agent 运行时执行请求并返回任务 ID。batch 为普通调试，grayscale 对应 A/B 的单侧执行。skillName 指定装载版本，tagSkill 标记未装载 Skill 的基线，供调试历史归类。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `query` (string)，必填，范围 1 到 20000 个字符 — 调试请求，1 到 20000 个字符。
  - `mode` (enum)，必填，取值 `"batch"`、`"grayscale"` — `batch` 为普通调试；`grayscale` 对应 A/B 对比中的单侧执行。
  - `skillName` (string)，最小 1 个字符 — 指定要装载的 Skill。
  - `skillVersion` (integer)，最小 0 — 装载的 Skill 版本，最小为 0。
  - `tagSkill` (string)，最小 1 个字符 — 为未装载 Skill 的基线执行打上标记，供调试历史归类。

#### 返回

- `202` — 提交调试执行
  返回一个对象，字段如下：
    - `jobId` (string)，必填，最小 1 个字符 — 调试任务编号，用于查询任务状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/execute"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 26a2d165-368f-35e5-579c-2aa7cf66fe06"
  -d '{
    "query": "帮我查一下订单 A-1024 的状态",
    "mode": "batch",
    "skillName": "order-lookup",
    "skillVersion": 3
  }'
```

响应：

```json
{
  "jobId": "job-58"
}
```

### 读取调试执行

`GET /v1/projects/{projectId}/diagnosis/execute/{jobId}`

按项目与调用者读取任务。输出、时间、Token 和已归档证据随完成结果返回；无权限访问的任务按不可见处理。失败结果返回有错误码的明细。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `jobId` (string)，路径，必填，最小 1 个字符 — 调试任务编号。

#### 返回

- `200` — 读取调试进度或终态结果
  返回一个 [DebugJob](#debugjob调试执行任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/execute/job-58"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "status": "completed",
  "output": "订单 A-1024 已发货，预计明天送达。",
  "timeCost": "4.2s",
  "tokenUsage": 1830,
  "sessionId": "session-88",
  "executionId": "execution-31",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```
