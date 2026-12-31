# 实验运行

## 端点

### 登记一次可恢复的实验运行

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/runs`

Harbor Job 题包超出大小或归档条目额度时返回 HTTP 413。错误响应包含触发上限的题目、实际值和上限。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `experimentId` (string)，路径，必填，format uuid — 实验编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 256 个字符 — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `202` — 运行编号
  返回一个对象，字段如下：
    - `id` (string)，必填，format uuid — 编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/runs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Idempotency-Key: idem-key-1"
```

响应：

```json
{
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
}
```

### 查询运行状态及评分

`GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}/report`

查询运行状态及评分。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `includeBaseline` (boolean)，查询，默认 `false` — 实验详情页请求同评测基线趋势时传 true。只返回当前用户可见的已完成可比实验。

#### 返回

- `200` — 实验与已发布的结果
  返回一个 [ExperimentReport](common.md#experimentreport实验报告对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/report?includeBaseline=False"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "experiment": {
    "skill": {
      "name": "订单路由评测",
      "version": 0,
      "preset": "use-case",
      "model": "gpt-4o-mini"
    },
    "name": "订单路由评测",
    "plan": {
      "evaluators": [
        {
          "key": "task-completion",
          "version": "1"
        }
      ],
      "mode": "score_only",
      "evidence": [
        {
          "caseId": "case-1",
          "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "spanId": "0123456789abcdef"
        }
      ]
    },
    "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "state": "completed"
  },
  "results": [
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
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ]
}
```

### 按实验配置补扫 Trace

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/rescan`

按固定评测集匹配 Trace 输入。已存在的记录复用，运行中或实验无固定评测集时返回 409。

联调模式：EVALUATION_WORKBENCH_MOCK=1；使用调用者的工作台模拟实验；追加和补扫限已有 Trace 评分实验。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `200` — 按实验配置补扫 Trace
  返回一个对象，字段如下：
    - `added` (integer)，必填，最小 0 — 新增的用例数。
    - `reused` (integer)，必填，最小 0 — 复用的既有用例数。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/rescan"
  -H "Authorization: Bearer <项目令牌>"
  -H "Idempotency-Key: idem-key-1"
```

响应：

```json
{
  "added": 0,
  "reused": 0
}
```
