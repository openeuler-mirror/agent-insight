# 评测配置

## EvaluationConfig（评测配置对象）

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓",
  "id": "1",
  "editable": true,
  "parseStatus": "completed"
}
```

### 属性

- `datasetType` (enum)，必填，取值 `"routing"`、`"outcome"`、`"combined"` — 评测集类型：`routing` 为路由评测，`outcome` 为结果评测，`combined` 为两者兼有。
- `query` (string)，可为 null — 用户查询。
- `skill` (string)，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
- `expectedSkills` (array of [ExpectedSkill](#expectedskill期望-skill-对象)) — 预期触发的 Skill 列表。
- `standardAnswer` (string)，必填 — 标准答案。
- `routingIntent` (string)，可为 null — 路由意图。
- `routingAnchors` (array of string) — 路由锚点列表。
- `rootCauses` (array of [WeightedPoint](#weightedpoint加权评分点对象)) — 参考要点列表。
- `keyActions` (array of [WeightedPoint](#weightedpoint加权评分点对象)) — 关键动作列表。
- `id` (string)，必填，最小 1 个字符 — 编号。
- `editable` (boolean)，必填 — 是否可以编辑。
- `parseStatus` (enum)，必填，取值 `"parsing"`、`"completed"`、`"failed"` — 文档解析状态：`parsing` 解析中，`completed` 已完成，`failed` 失败。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 处理失败的原因。
- `extractedKeyActions` (array of object)，可为 null — 从文档中提取的关键动作列表；未提取时为 `null`。
  - 每一项：
    - `content` (string)，必填 — 动作内容。
    - `weight` (number)，必填 — 动作权重。
    - `id` (string)，必填，最小 1 个字符 — 动作编号。
    - `controlFlowType` (string)，必填 — 控制流类型。
    - `condition` (string) — 分支条件。
    - `branchLabel` (string) — 分支标签。
    - `loopCondition` (string) — 循环条件。
    - `expectedMinCount` (integer)，最小 0 — 预期最少执行次数。
    - `expectedMaxCount` (integer)，最小 0 — 预期最多执行次数。
    - `skillSource` (string) — 动作来源的 Skill。
    - `groupId` (string)，最小 1 个字符 — 动作所属分组编号。

## ExpectedSkill（期望 Skill 对象）

```json
{
  "skill": "order-routing",
  "version": 0
}
```

### 属性

- `skill` (string)，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，必填，最小 0，可为 null — Skill 版本号；不限版本时为 `null`。

## WeightedPoint（加权评分点对象）

```json
{
  "content": "检查订单路由规则",
  "weight": 1
}
```

### 属性

- `content` (string)，必填 — 评分点内容。
- `weight` (number)，必填 — 评分点权重。

## ConfigImport（评测配置导入对象）

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓"
}
```

### 属性

- `datasetType` (enum)，必填，取值 `"routing"`、`"outcome"`、`"combined"` — 评测集类型：`routing` 为路由评测，`outcome` 为结果评测，`combined` 为两者兼有。
- `query` (string)，可为 null — 查询文本。
- `skill` (string)，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
- `expectedSkills` (array of [ExpectedSkill](#expectedskill期望-skill-对象)) — 预期触发的 Skill 列表。
- `standardAnswer` (string) — 标准答案。
- `routingIntent` (string)，可为 null — 路由意图。
- `routingAnchors` (array of string) — 路由锚点列表。
- `rootCauses` (array of [WeightedPoint](#weightedpoint加权评分点对象)) — 参考要点列表。
- `keyActions` (array of [WeightedPoint](#weightedpoint加权评分点对象)) — 关键动作列表。

## ConfigCreate（评测配置创建请求对象）

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓"
}
```

### 属性

- `datasetType` (enum)，必填，取值 `"routing"`、`"outcome"`、`"combined"` — 评测集类型：`routing` 为路由评测，`outcome` 为结果评测，`combined` 为两者兼有。
- `query` (string)，可为 null — 查询文本。
- `skill` (string)，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
- `expectedSkills` (array of [ExpectedSkill](#expectedskill期望-skill-对象)) — 预期触发的 Skill 列表。
- `standardAnswer` (string) — 标准答案。
- `documentContent` (string) — 文档正文。

## ConfigDocumentUpload（评测配置文档上传对象）

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓",
  "document": "<文件内容>"
}
```

### 属性

- `datasetType` (enum)，必填，取值 `"routing"`、`"outcome"`、`"combined"` — 评测集类型：`routing` 为路由评测，`outcome` 为结果评测，`combined` 为两者兼有。
- `query` (string)，可为 null — 查询文本。
- `skill` (string)，最小 1 个字符 — Skill 名称。
- `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
- `expectedSkills` (string) — JSON 编码的预期 Skill 数组。
- `standardAnswer` (string) — 标准答案。
- `document` (string)，必填，format binary — UTF-8 文本或含文本层的 PDF。

## RoutingBackfill（路由补全结果对象）

```json
{
  "processed": 0,
  "updated": 0,
  "failed": 0,
  "remainingEstimate": 0,
  "results": [
    {
      "id": "1",
      "query": "检查订单路由规则",
      "status": "updated",
      "intent": "路由到华东仓",
      "anchors": [
        "华东仓"
      ]
    }
  ]
}
```

### 属性

- `processed` (integer)，必填，最小 0 — 已处理的记录数。
- `updated` (integer)，必填，最小 0 — 已更新的记录数。
- `failed` (integer)，必填，最小 0 — 回填失败的配置数。
- `remainingEstimate` (integer)，必填，最小 0 — 剩余待处理记录的估计数。
- `results` (array of object 或 object)，必填 — 各配置的回填结果列表。

## 端点

### 列出评测配置

`GET /v1/projects/{projectId}/evaluation/config`

读取当前项目中调用者可见的路由、效果及综合评测配置，区分共享配置与当前操作者可修改的配置。

联调模式：默认持久化手工配置与上传文本；EVALUATION_CONFIGURATION_MOCK=1 可显式选择隔离联调实现。真实自动提取需要已接通的模型能力。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 列出评测配置
  返回一个对象，字段如下：
    - `items` (array of [EvaluationConfig](#evaluationconfig评测配置对象))，必填 — 当前页的记录列表。
    - `canBackfillAll` (boolean)，必填 — 是否可以为全部配置回填路由信息。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/config"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [],
  "canBackfillAll": true
}
```

### 批量替换评测配置

`POST /v1/projects/{projectId}/evaluation/config`

在同一事务中验证并替换当前操作者在当前项目内的配置，空数组清空其配置。共享配置和其他用户配置保留。

联调模式：默认持久化手工配置与上传文本；EVALUATION_CONFIGURATION_MOCK=1 可显式选择隔离联调实现。真实自动提取需要已接通的模型能力。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `configs` (array of [ConfigImport](#configimport评测配置导入对象))，必填 — 配置列表。

#### 返回

- `200` — 批量替换评测配置
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 是否成功。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/config"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "configs": [
      {
        "datasetType": "routing",
        "query": "检查订单路由规则",
        "skill": "order-routing",
        "skillVersion": 3,
        "standardAnswer": "订单 ord-1001 路由至华东仓"
      }
    ]
  }'
```

响应：

```json
{
  "success": true
}
```

### 创建并解析评测配置

`POST /v1/projects/{projectId}/evaluation/config/create`

路由配置需要问题以及预期 Skill 或目标 Skill。效果或综合配置需要目标 Skill，以及标准答案、文档内容或上传文件。验证重复配置，然后登记异步解析，最终状态由详情接口读取。 Multipart 文档支持可提取文本的 PDF 和 UTF-8 文本。

联调模式：默认持久化手工配置与上传文本；EVALUATION_CONFIGURATION_MOCK=1 可显式选择隔离联调实现。真实自动提取需要已接通的模型能力。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：[ConfigCreate](#configcreate评测配置创建请求对象)，属性见上文。

#### 返回

- `202` — 创建并解析评测配置
  返回一个 [EvaluationConfig](#evaluationconfig评测配置对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 已存在相同类型和问题的配置。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/config/create"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "datasetType": "routing",
    "query": "检查订单路由规则",
    "skill": "order-routing",
    "skillVersion": 3,
    "standardAnswer": "订单 ord-1001 路由至华东仓"
  }'
```

响应：

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓",
  "id": "1",
  "editable": true,
  "parseStatus": "completed"
}
```

### 重新解析已有配置

`POST /v1/projects/{projectId}/evaluation/config/reparse`

异步重新解析当前账号的配置，使用已配置的模型提取路由签名、标准答案和评测点。效果与综合评测可读取已保存的 Skill 流程。通过配置详情查看进度和错误编号。相同幂等键不会重复登记。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `id` (string)，必填，最小 1 个字符 — 编号。

#### 返回

- `202` — 重新解析已有配置
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 是否成功。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/config/reparse"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "id": "1"
  }'
```

响应：

```json
{
  "success": true
}
```

### 补全路由意图和锚点

`POST /v1/projects/{projectId}/evaluation/config/backfill-routing`

使用调用者配置的模型补齐当前项目工作区的路由意图和锚点。默认处理当前账号的配置。allUsers 需要项目管理员权限。每个配置分别返回成功或失败。相同幂等键完成后返回已保存的结果。处理中的并发请求返回可重试的 409。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `limit` (integer)，范围 1 到 50，默认 `10` — 返回的最大条数。
  - `concurrency` (integer)，范围 1 到 4，默认 `3` — 并发数。
  - `includeCompleted` (boolean)，默认 `false` — 是否包含已完成的实验。
  - `allUsers` (boolean)，默认 `false` — 是否包含所有用户的实验。

#### 返回

- `200` — 补全路由意图和锚点
  返回一个 [RoutingBackfill](#routingbackfill路由补全结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/config/backfill-routing"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "limit": 50,
    "concurrency": 2
  }'
```

响应：

```json
{
  "processed": 0,
  "updated": 0,
  "failed": 0,
  "remainingEstimate": 0,
  "results": [
    {
      "id": "1",
      "query": "检查订单路由规则",
      "status": "updated",
      "intent": "路由到华东仓",
      "anchors": [
        "华东仓"
      ]
    }
  ]
}
```

### 读取配置详情和解析进度

`GET /v1/projects/{projectId}/evaluation/configs/{configId}/status`

按配置 ID 返回参考答案、预期 Skill、路由锚点、关键动作和解析进度。旧接口 check_login 与 check_org 分支由 GET /v1/auth/login-mode 提供。

联调模式：默认持久化手工配置与上传文本；EVALUATION_CONFIGURATION_MOCK=1 可显式选择隔离联调实现。真实自动提取需要已接通的模型能力。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `configId` (string)，路径，必填，最小 1 个字符 — 配置编号。

#### 返回

- `200` — 读取配置详情和解析进度
  返回一个 [EvaluationConfig](#evaluationconfig评测配置对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/configs/cfg-1/status"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "datasetType": "routing",
  "query": "检查订单路由规则",
  "skill": "order-routing",
  "skillVersion": 3,
  "standardAnswer": "订单 ord-1001 路由至华东仓",
  "id": "1",
  "editable": true,
  "parseStatus": "completed"
}
```
