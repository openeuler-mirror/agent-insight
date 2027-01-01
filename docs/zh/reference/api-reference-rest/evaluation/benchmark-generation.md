# Benchmark 数据生成

## SkillBenchmarkGeneration（Skill Benchmark 生成结果对象）

```json
{
  "skill": {
    "id": "1",
    "name": "订单路由评测",
    "version": 0
  },
  "generator_skills": [
    "order-routing"
  ],
  "created": {
    "routing": [
      {
        "id": "1",
        "query": "检查订单路由规则",
        "skill": "order-routing",
        "skillVersion": 3
      }
    ],
    "outcome": [
      {
        "id": "1",
        "query": "检查订单路由规则",
        "skill": "order-routing",
        "skillVersion": 3
      }
    ]
  },
  "skipped": {
    "routingDuplicates": [
      "case-2"
    ],
    "outcomeAlreadyExists": true
  },
  "inventory": {
    "routingCount": 0,
    "outcomeCount": 0
  }
}
```

### 属性

- `skill` (object)，必填 — Skill 名称。
  - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
  - `name` (string)，必填，范围 1 到 256 个字符 — 名称。
  - `version` (integer)，必填，最小 0 — 版本号。
- `generator_skills` (array of string)，必填 — 参与生成的 Skill 列表。
- `created` (object)，必填 — 本次新建的评测用例。
  - `routing` (array of `SkillBenchmarkSample`)，必填 — 新建的路由评测用例列表。
    - 每一项：
      - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
      - `query` (string)，可为 null — 查询文本。
      - `skill` (string) — Skill 名称。
      - `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
      - `dataset_type` (string)
      - `routing_intent` (string)
      - `routing_anchors` (array of string)
  - `outcome` (array of `SkillBenchmarkSample`)，必填 — 新建的结果评测用例列表。
    - 每一项：
      - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
      - `query` (string)，可为 null — 查询文本。
      - `skill` (string) — Skill 名称。
      - `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
      - `dataset_type` (string)
      - `routing_intent` (string)
      - `routing_anchors` (array of string)
- `skipped` (object)，必填 — 因重复或已存在而跳过的用例统计。
  - `routingDuplicates` (array of string)，必填 — 因重复而跳过的路由评测用例编号列表。
  - `outcomeAlreadyExists` (boolean)，必填 — 因结果评测用例已存在而跳过的数量。
- `inventory` (object)，必填 — 现有评测用例的清单统计。
  - `routingCount` (integer)，必填，最小 0 — 路由评测用例数。
  - `outcomeCount` (integer)，必填，最小 0 — 结果评测用例数。

## 端点

### 生成召回率和执行效果评测数据

`POST /v1/projects/{projectId}/evaluation/skills/{name}/benchmark-generate`

为指定版本的 Skill 生成召回率和执行效果评测数据。

联调模式：EVALUATION_BENCHMARK_MOCK=1；模拟评测集、执行目标、结果和附件。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `name` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- 请求体（JSON，必填）：
  - `version` (integer)，必填，最小 0 — 版本号。
  - `includeRouting` (boolean)，默认 `true` — 是否生成路由评测集。
  - `includeOutcome` (boolean)，默认 `true` — 是否生成结果评测集。
  - `routingCount` (integer)，范围 1 到 8，默认 `4` — 生成的路由评测用例数量。

#### 返回

- `200` — 成功
  返回一个 [SkillBenchmarkGeneration](#skillbenchmarkgenerationskill-benchmark-生成结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skills/order-routing/benchmark-generate"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "version": 0
  }'
```

响应：

```json
{
  "skill": {
    "id": "1",
    "name": "订单路由评测",
    "version": 0
  },
  "generator_skills": [
    "order-routing"
  ],
  "created": {
    "routing": [
      {
        "id": "1",
        "query": "检查订单路由规则",
        "skill": "order-routing",
        "skillVersion": 3
      }
    ],
    "outcome": [
      {
        "id": "1",
        "query": "检查订单路由规则",
        "skill": "order-routing",
        "skillVersion": 3
      }
    ]
  },
  "skipped": {
    "routingDuplicates": [
      "case-2"
    ],
    "outcomeAlreadyExists": true
  },
  "inventory": {
    "routingCount": 0,
    "outcomeCount": 0
  }
}
```
