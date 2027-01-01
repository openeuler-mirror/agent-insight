# 实验结果修正

## 端点

### 设置或撤销人工修正

`PATCH /v1/projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}`

仅修改已经评分的结果。机器分保留，人工分范围 0–100，保留一位小数。撤销时同时清理理由、作者和时间。

联调模式：普通实验使用真实持久化。EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1 时，工作台和实验式轨迹 Mock 可另行演示反馈。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `resultId` (string)，路径，必填，最小 1 个字符 — 结果编号。
- 请求体（JSON，必填）：
  - 包含 `humanReason`：
    - `humanScore` (number)，必填，范围 0 到 100 — 人工修正后的分数，范围 0 至 100；未修正时为 `null`。
    - `humanReason` (string)，必填，范围 1 到 1000 个字符 — 人工修正的理由。
  - 或 `humanScore` 为 `null`：
    - `humanScore` (enum)，必填，取值 `null`，可为 null — 人工修正后的分数，范围 0 至 100；未修正时为 `null`。

#### 返回

- `200` — 设置或撤销人工修正
  返回一个 [ManagedResult](common.md#managedresult实验结果管理信息对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/results/result-1"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "humanScore": 0,
    "humanReason": "参考答案有误，按实际结果修正。"
  }'
```

响应：

```json
{
  "caseId": "case-1",
  "evaluator": {
    "key": "task-completion",
    "version": "1"
  },
  "status": "scored",
  "score": 85.5,
  "minimum": 1,
  "maximum": 1,
  "actualOutput": "订单 ord-1001 路由至华东仓",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "id": "1",
  "humanScore": 0,
  "humanReason": "参考答案有误，按实际结果修正。",
  "humanBy": "user-1",
  "humanAt": "2026-05-12T09:00:00.000Z"
}
```

### 重跑指定结果的评估器

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}/retry`

使用已保存的输入、参考答案和原评估器版本重新评分。成功后仅替换指定机器评分并清理其人工调整。

联调模式：EVALUATION_WORKBENCH_MOCK=1；使用调用者的工作台模拟实验；追加和补扫限已有 Trace 评分实验。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `resultId` (string)，路径，必填，最小 1 个字符 — 结果编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `202` — 重跑指定结果的评估器
  返回一个 [Acceptance](common.md#acceptance验收状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/results/result-1/retry"
  -H "Authorization: Bearer <项目令牌>"
  -H "Idempotency-Key: idem-key-1"
```

响应：

```json
{
  "id": "1",
  "state": "running"
}
```
