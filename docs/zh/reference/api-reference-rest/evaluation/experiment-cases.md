# 实验用例

## AppendCase（追加用例请求对象）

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
- `traceId` (string)，必填，匹配 `^[a-f0-9]{32}$` — Trace 编号。
- `revision` (string)，必填，最小 1 个字符 — 版本号，从 1 开始递增。
- `executionSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 子 Agent 的根 Span 或 Skill 工作台所选的输出 Span。省略时保留整条 Trace 证据。
- `spanId` (string)，必填，匹配 `^[a-f0-9]{16}$` — Span 编号，16 位十六进制。
- `referenceOutput` (string)，最大 200000 个字符 — 参考输出。

## 端点

### 从已有 Trace 追加用例

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases`

实验有固定评测集时，服务端校验 caseId 和 Trace 的对应输入。无评测集时从指定 Trace 版本固定输入，用 caseId 标识新增用例。评分从指定 Trace 版本与 Span 读取输出。未传 referenceOutput 时沿用固定评测集参考答案或空参考。重放相同选择复用原用例。

联调模式：EVALUATION_WORKBENCH_MOCK=1；使用调用者的工作台模拟实验；追加和补扫限已有 Trace 评分实验。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `cases` (array of [AppendCase](#appendcase追加用例请求对象))，必填，范围 1 到 100 项 — 用例列表。

#### 返回

- `201` — 从已有 Trace 追加用例
  返回一个对象，字段如下：
    - `added` (integer)，必填，最小 0 — 新增的用例数。
    - `reused` (integer)，必填，最小 0 — 复用的既有用例数。
    - `evaluating` (boolean)，必填 — 是否已开始评分。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/cases"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "cases": [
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
  "added": 0,
  "reused": 0,
  "evaluating": true
}
```

### 从实验中移除用例

`DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}`

同时停止该用例后续工作。对 Harbor，已收到其他用例的结果会保留。如果需停止该用例所属的共享作业，尚未提交结果的其余用例将重新排队。移除最后一条用例时实验一并删除。

联调模式：EVALUATION_EXPERIMENT_TRAJECTORY_MOCK=1；仅删除实验式轨迹 Mock 的用例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，路径，必填，最小 1 个字符 — 用例编号。

#### 返回

- `200` — 从实验中移除用例
  返回一个对象，字段如下：
    - `deleted` (enum)，必填，取值 `true` — 是否已删除。
    - `experimentDeleted` (boolean)，必填 — 实验已隐藏，执行方正在确认取消。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/cases/case-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deleted": true,
  "experimentDeleted": true
}
```

### 按原配置重跑用例或重试失败评分

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}/retry`

沿用已保存的评测计划与执行端版本。原实验仍在运行或没有可重试的评分时返回 409。Harbor Job 题包超额时返回 HTTP 413。

联调模式：EVALUATION_EXPERIMENT_TRAJECTORY_MOCK=1；仅重试实验式轨迹 Mock 的用例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，路径，必填，最小 1 个字符 — 用例编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `202` — 按原配置重跑用例或重试失败评分
  返回一个 [Acceptance](common.md#acceptance验收状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/cases/case-1/retry"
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
