# 触发评测

## TriggerSetInfo（触发评测集信息对象）

```json
{
  "id": "1",
  "version": 1,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "status": "ready"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 触发评测集版本编号。
- `version` (integer)，必填，最小 1 — 版本号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `description` (string)，必填 — 版本说明。
- `status` (enum)，必填，取值 `"drafting"`、`"ready"`、`"failed"` — 版本状态：`drafting` 起草中，`ready` 就绪，`failed` 失败。
- `versionSource` (enum)，取值 `"manual"`、`"user-upload"`、`"llm-draft"` — 版本来源。
- `versionNote` (string)，可为 null — 版本备注；没有时为 `null`。
- `itemCount` (integer)，最小 0 — 条目数量。

## TriggerSetResponse（触发评测集响应对象）

```json
{
  "set": {
    "id": "1",
    "version": 1,
    "createdAt": "2026-05-12T09:00:00.000Z",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "status": "ready",
    "items": []
  },
  "versions": []
}
```

### 属性

- `set` (object)，必填，可为 null — 触发评测集版本；没有就绪版本时为 `null`。
  - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
  - `version` (integer)，必填，最小 1 — 版本号。
  - `createdAt` (string)，必填，format date-time — 创建时间。
  - `description` (string)，必填 — 说明。
  - `status` (enum)，必填，取值 `"drafting"`、`"ready"`、`"failed"` — 状态。
  - `items` (array of object)，必填 — 当前页的记录列表。
    - 每一项：
      - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
      - `query` (string)，必填 — 查询文本。
      - `shouldTrigger` (boolean)，必填 — 该输入是否应触发 Skill。
      - `rationale` (string) — 判定理由。
- `versions` (array of [TriggerSetInfo](#triggersetinfo触发评测集信息对象))，必填 — 历史版本列表。

## TriggerSet（触发评测集对象）

```json
{
  "id": "1",
  "version": 1,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "status": "ready",
  "items": []
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 条目编号。
- `version` (integer)，必填，最小 1 — 版本号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `description` (string)，必填 — 说明。
- `status` (enum)，必填，取值 `"drafting"`、`"ready"`、`"failed"` — 状态。
- `items` (array of object)，必填 — 当前页的记录列表。
  - 每一项：
    - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
    - `query` (string)，必填 — 查询文本。
    - `shouldTrigger` (boolean)，必填 — 该输入是否应触发 Skill。
    - `rationale` (string) — 判定理由。
    - `source` (enum)，取值 `"llm-draft"`、`"user-added"`、`"user-edited"`、`"trace-mined"` — 来源。
- `versionSource` (enum)，取值 `"manual"`、`"user-upload"`、`"llm-draft"` — 版本来源。
- `versionNote` (string)，可为 null — 版本备注；没有时为 `null`。
- `itemCount` (integer)，最小 0 — 条目数量。

## TriggerRun（触发评测运行对象）

```json
{
  "id": "1",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "skillVersion": 3,
  "status": "done",
  "passRate": 0,
  "truePositiveRate": 0,
  "falsePositiveRate": 0,
  "results": [
    {
      "itemId": "case-1",
      "query": "检查订单路由规则",
      "shouldTrigger": true,
      "runsTriggered": 0,
      "runsTotal": 0,
      "pass": true
    }
  ],
  "errorCode": "TOOL_TIMEOUT",
  "errorId": "err-1"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 运行编号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `skillVersion` (integer)，必填，最小 1 — Skill 版本号。
- `status` (enum)，必填，取值 `"running"`、`"done"`、`"failed"`、`"cancelled"` — 运行状态：`running` 运行中，`done` 已完成，`failed` 失败，`cancelled` 已取消。
- `passRate` (number)，必填，范围 0 到 1，可为 null — 通过率，范围 0 至 1；没有结果时为 `null`。
- `truePositiveRate` (number)，必填，范围 0 到 1，可为 null — 真阳性率，范围 0 至 1；没有结果时为 `null`。
- `falsePositiveRate` (number)，必填，范围 0 到 1，可为 null — 假阳性率，范围 0 至 1；没有结果时为 `null`。
- `results` (array of object)，必填 — 各条目的触发结果列表。
  - 每一项：
    - `itemId` (string)，必填，范围 1 到 256 个字符 — 条目编号。
    - `query` (string)，必填 — 查询文本。
    - `shouldTrigger` (boolean)，必填 — 该输入是否应触发 Skill。
    - `runsTriggered` (integer)，必填，最小 0 — 触发 Skill 的运行次数。
    - `runsTotal` (integer)，必填，最小 0 — 总运行次数。
    - `pass` (boolean)，必填 — 该条目是否通过。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 错误信息。
- `errorCode` (string) — 错误码。
- `errorId` (string) — 错误定位编号。

## TriggerRunRequest（触发评测运行请求对象）

```json
{
  "skillVersion": 3,
  "triggerSetId": "tv-1",
  "runsPerQuery": 1,
  "triggerThreshold": 0,
  "timeoutMs": 120000,
  "concurrency": 2,
  "modelConfigId": "mcfg-1"
}
```

### 属性

- `skillVersion` (integer)，必填，最小 1 — Skill 版本号。
- `triggerSetId` (string)，必填，范围 1 到 256 个字符 — 触发集编号。
- `runsPerQuery` (integer)，必填，范围 1 到 10 — 每个输入的运行次数。
- `triggerThreshold` (number)，必填，范围 0 到 1 — 判定触发的阈值，范围 0 至 1。
- `timeoutMs` (integer)，范围 5000 到 300000，默认 `60000` — 单次运行的超时，单位为毫秒。
- `concurrency` (integer)，范围 1 到 10，默认 `5` — 并发数。
- `modelConfigId` (string)，最小 1 个字符 — 模型配置编号。

## 端点

### 查询触发评测集及历史版本

`GET /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}`

未指定 versionId 时显示最新就绪版本。若当前没有就绪版本，返回 set=null。versions 始终含起草中或失败的记录，供历史选择与状态刷新。指定 versionId 时只读取该 Skill 的对应版本。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `versionId` (string)，查询，范围 1 到 256 个字符 — 触发评测集版本编号；省略时读取最新就绪版本。

#### 返回

- `200` — 成功
  返回一个 [TriggerSetResponse](#triggersetresponse触发评测集响应对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing?versionId=tv-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "set": {
    "id": "1",
    "version": 1,
    "createdAt": "2026-05-12T09:00:00.000Z",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "status": "ready",
    "items": []
  },
  "versions": []
}
```

### 创建或保存最新就绪的触发评测集

`POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}`

若没有就绪版本则创建手工版本。指定 versionId 时，只允许写最新就绪的同一版本。历史版本返回 409。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `versionId` (string)，最小 1 个字符 — 版本编号。
  - `description` (string) — 说明。
  - `items` (array of object)，必填 — 当前页的记录列表。
    - 每一项：
      - `id` (string)，最小 1 个字符 — 编号。
      - `query` (string)，必填，最小 1 个字符 — 查询文本。
      - `shouldTrigger` (boolean)，必填 — 该输入是否应触发 Skill。
      - `rationale` (string) — 判定理由。
      - `source` (enum)，取值 `"llm-draft"`、`"user-added"`、`"user-edited"`、`"trace-mined"` — 来源。

#### 返回

- `200` — 创建或保存最新就绪的触发评测集
  返回一个对象，字段如下：
    - `set` ([TriggerSet](#triggerset触发评测集对象))，必填 — 触发评测集版本；没有就绪版本时为 `null`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "items": []
  }'
```

响应：

```json
{
  "set": {
    "id": "1",
    "version": 1,
    "createdAt": "2026-05-12T09:00:00.000Z",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "status": "ready",
    "items": []
  }
}
```

### 删除该 Skill 下的所有触发评测集版本

`DELETE /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}`

仅删除当前项目内有权管理的该 Skill 触发集及版本，不允许操作正在被当前任务使用的版本。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。

#### 返回

- `200` — 删除该 Skill 下的所有触发评测集版本
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 是否成功。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "success": true
}
```

### 按 Skill 版本查询触发评测历史

`GET /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/runs`

按创建时间降序返回可见的评测运行。指定 skillVersion 时只查该版本。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `skillVersion` (integer)，查询，最小 1 — Skill 版本号。
- `limit` (integer)，查询，范围 1 到 50，默认 `50` — 返回的最大条数。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `runs` (array of [TriggerRun](#triggerrun触发评测运行对象))，必填 — 运行列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing/runs?skillVersion=3&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "runs": [
    {
      "id": "1",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "skillVersion": 3,
      "status": "done",
      "passRate": 0,
      "truePositiveRate": 0,
      "falsePositiveRate": 0,
      "results": [
        {
          "itemId": "case-1",
          "query": "检查订单路由规则",
          "shouldTrigger": true,
          "runsTriggered": 0,
          "runsTotal": 0,
          "pass": true
        }
      ],
      "errorCode": "TOOL_TIMEOUT",
      "errorId": "err-1"
    }
  ]
}
```

### 启动触发评测

`POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run`

固定 Skill 和触发评测集的版本，异步执行后通过评测历史读取结果。正在执行的同版本可返回冲突。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：[TriggerRunRequest](#triggerrunrequest触发评测运行请求对象)，属性见上文。

#### 返回

- `202` — 成功
  返回一个对象，字段如下：
    - `run` ([TriggerRun](#triggerrun触发评测运行对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing/run"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "skillVersion": 3,
    "triggerSetId": "tv-1",
    "runsPerQuery": 1,
    "triggerThreshold": 0,
    "timeoutMs": 120000,
    "concurrency": 2,
    "modelConfigId": "mcfg-1"
  }'
```

响应：

```json
{
  "run": {
    "id": "1",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "skillVersion": 3,
    "status": "done",
    "passRate": 0,
    "truePositiveRate": 0,
    "falsePositiveRate": 0,
    "results": [
      {
        "itemId": "case-1",
        "query": "检查订单路由规则",
        "shouldTrigger": true,
        "runsTriggered": 0,
        "runsTotal": 0,
        "pass": true
      }
    ],
    "errorCode": "TOOL_TIMEOUT",
    "errorId": "err-1"
  }
}
```

### 起草触发评测集新版本

`POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/draft`

生成 drafting 版本立即返回。并发起草返回 409。旧就绪版本保留。通过版本列表查询转为 ready 或 failed。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `modelConfigId` (string)，最小 1 个字符 — 模型配置编号。

#### 返回

- `202` — 用当前 SKILL.md 起草触发评测集新版本
  返回一个对象，字段如下：
    - `set` ([TriggerSet](#triggerset触发评测集对象))，必填 — 触发评测集版本；没有就绪版本时为 `null`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing/draft"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "modelConfigId": "mcfg-1"
  }'
```

响应：

```json
{
  "set": {
    "id": "1",
    "version": 1,
    "createdAt": "2026-05-12T09:00:00.000Z",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "status": "ready",
    "items": []
  }
}
```

### 导入用例为触发评测集新版本

`POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/upload`

JSON 上传和评测集导入共用。所有导入项的来源标记为 user-added。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `items` (array of object)，必填，最小 1 项 — 当前页的记录列表。
    - 每一项：
      - `id` (string)，最小 1 个字符 — 编号。
      - `query` (string)，必填，最小 1 个字符 — 查询文本。
      - `shouldTrigger` (boolean)，必填 — 该输入是否应触发 Skill。
      - `rationale` (string) — 判定理由。
      - `source` (enum)，取值 `"llm-draft"`、`"user-added"`、`"user-edited"`、`"trace-mined"` — 来源。
  - `note` (string)，最大 200 个字符 — 备注。

#### 返回

- `201` — 导入用例为触发评测集新版本
  返回一个对象，字段如下：
    - `set` ([TriggerSet](#triggerset触发评测集对象))，必填 — 触发评测集版本；没有就绪版本时为 `null`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing/upload"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "items": [
      {
        "id": "1",
        "query": "检查订单路由规则",
        "shouldTrigger": true,
        "rationale": "路由结果与参考答案一致。",
        "source": "llm-draft"
      }
    ],
    "note": "第三个稳定版本"
  }'
```

响应：

```json
{
  "set": {
    "id": "1",
    "version": 1,
    "createdAt": "2026-05-12T09:00:00.000Z",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "status": "ready",
    "items": []
  }
}
```

### 终止指定触发评测运行

`POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run/{runId}/cancel`

协调停止当前运行并持久化取消状态。重复请求返回当前记录，已结束运行的状态不变。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `skillName` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `runId` (string)，路径，必填，最小 1 个字符 — 运行编号。

#### 返回

- `200` — 终止指定触发评测运行
  返回一个对象，字段如下：
    - `run` ([TriggerRun](#triggerrun触发评测运行对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-eval/trigger/order-routing/run/run-1/cancel"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "run": {
    "id": "1",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "skillVersion": 3,
    "status": "done",
    "passRate": 0,
    "truePositiveRate": 0,
    "falsePositiveRate": 0,
    "results": [
      {
        "itemId": "case-1",
        "query": "检查订单路由规则",
        "shouldTrigger": true,
        "runsTriggered": 0,
        "runsTotal": 0,
        "pass": true
      }
    ],
    "errorCode": "TOOL_TIMEOUT",
    "errorId": "err-1"
  }
}
```
