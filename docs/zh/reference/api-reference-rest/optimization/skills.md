# Skill 目录

列出当前调用者可见的 Skill 及其版本，读取指定版本的文件，并查看版本的使用统计和运行记录。列表接口支持按名称或描述搜索、按分类和来源筛选。

## SkillCatalog（Skill 列表对象）

```json
{
  "items": [
    {
      "name": "order-routing",
      "description": "根据订单来源、金额和目的地选择发货仓库，并生成发货单。",
      "category": "业务流程",
      "sourceOwner": null,
      "tags": [
        "订单",
        "发货"
      ],
      "author": null,
      "updatedAt": "2026-05-12T09:00:00.000Z",
      "activeVersion": 3,
      "versions": [
        {
          "version": 3,
          "createdAt": "2026-05-12T08:30:00.000Z",
          "changeLog": "补充偏远地区的运费说明。"
        },
        {
          "version": 4,
          "createdAt": "2026-05-12T09:00:00.000Z",
          "changeLog": "补充跨境订单的税费计算说明。",
          "optimizationVerification": "platform",
          "externalVerification": {
            "status": "pending"
          }
        }
      ]
    }
  ],
  "total": 12,
  "page": 1,
  "pageSize": 9,
  "pages": 2
}
```

### 属性

- `items` (array of [SkillSummary](#skillsummaryskill-摘要对象))，必填 — 当前页的 Skill 摘要列表。
- `nextCursor` (string)，最小 1 个字符 — 下一页的游标，作为下一次请求的 `cursor` 参数；已是最后一页时省略。
- `total` (integer)，最小 0 — 符合筛选条件的 Skill 总数。
- `page` (integer)，最小 1 — 当前页码，从 1 开始；使用 `cursor` 时按游标所在位置换算。
- `pageSize` (integer)，范围 1 到 36 — 每页返回的 Skill 数量。
- `pages` (integer)，最小 1 — 总页数，至少为 1。

## SkillSummary（Skill 摘要对象）

```json
{
  "name": "order-routing",
  "description": "根据订单来源、金额和目的地选择发货仓库，并生成发货单。",
  "category": "业务流程",
  "sourceOwner": null,
  "tags": [
    "订单",
    "发货"
  ],
  "author": null,
  "updatedAt": "2026-05-12T09:00:00.000Z",
  "activeVersion": 3,
  "versions": [
    {
      "version": 3,
      "createdAt": "2026-05-12T08:30:00.000Z",
      "changeLog": "补充偏远地区的运费说明。"
    },
    {
      "version": 4,
      "createdAt": "2026-05-12T09:00:00.000Z",
      "changeLog": "补充跨境订单的税费计算说明。",
      "optimizationVerification": "platform",
      "externalVerification": {
        "status": "pending"
      }
    }
  ]
}
```

### 属性

- `name` (string)，必填，最小 1 个字符 — Skill 名称，作为接口路径中的 `name` 使用。
- `description` (string)，必填 — Skill 的功能描述。
- `category` (string) — Skill 所属的分类。
- `sourceOwner` (string)，可为 null — Skill 来源所有者的标识；为 `null` 时表示公共来源。
- `tags` (array of string) — Skill 的标签列表。
- `visibility` (string) — Skill 的可见范围。
- `author` (string)，可为 null — Skill 的作者；未知时为 `null`。
- `updatedAt` (string)，format date-time — Skill 最近一次更新的时间。
- `activeVersion` (integer)，必填，format int32，最小 0 — 当前生效的版本号，新会话默认加载该版本。
- `canManage` (boolean) — 当前调用者是否能管理此 Skill。页面仅在值为 true 时开放变更操作。
- `isUploaded` (boolean) — Skill 是否已标记为启用。
- `versions` (array of [SkillVersionSummary](common.md#skillversionsummary版本摘要对象))，必填 — 该 Skill 的版本摘要列表。

## SkillVersionFiles（版本文件对象）

```json
{
  "skill": {
    "id": "skill-1",
    "revision": "v3",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
  "files": [
    "SKILL.md",
    "references/warehouses.md"
  ],
  "name": "order-routing",
  "version": 3,
  "activeVersion": 3,
  "fileContents": {
    "SKILL.md": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
    "references/warehouses.md": "# 仓库清单\n\n- 华东仓：上海、江苏、浙江\n- 华南仓：广东、广西"
  }
}
```

### 属性

- `skill` ([Asset](common.md#asset资源引用对象))，必填
- `content` (string)，必填 — 此版本的 SKILL.md 文本
- `files` (array of string)，必填 — 该版本包含的全部文件在 Skill 内的相对路径。
- `name` (string) — Skill 名称；仅在请求参数 `includeFiles` 为 `true` 时返回。
- `version` (integer)，最小 0 — 所读取的版本号；仅在请求参数 `includeFiles` 为 `true` 时返回。
- `activeVersion` (integer)，最小 0 — 该 Skill 当前生效的版本号；仅在请求参数 `includeFiles` 为 `true` 时返回。
- `fileContents` (object，值为 string) — 文件相对路径到文本内容的映射；仅在请求参数 `includeFiles` 为 `true` 时返回。

## SkillVersionStatistics（版本使用统计对象）

```json
{
  "version": 3,
  "createdAt": "2026-05-12T08:30:00.000Z",
  "changeLog": "补充偏远地区的运费说明。",
  "author": "ops@example.com",
  "usage": {
    "calls7d": 120,
    "agents": 4,
    "successRate": 91.7,
    "p95Latency": 2150.5
  },
  "trend": [
    8,
    9,
    7,
    10,
    12,
    11,
    6,
    9,
    10,
    8,
    11,
    9,
    10,
    9
  ],
  "executions": [
    {
      "id": "run-1",
      "time": "2026-05-12T09:10:00.000Z",
      "status": "success",
      "latency": 1.8,
      "taskId": "task-1",
      "agent": "order-agent",
      "agentId": "agent-1",
      "input": "为订单 SO-1024 选择发货仓库",
      "output": "华东仓",
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
    }
  ]
}
```

### 属性

- `version` (integer)，必填，format int32，最小 0 — 版本号，创建新版本时按顺序递增分配。
- `createdAt` (string)，必填，format date-time — 版本的创建时间。
- `semanticVersion` (string)，可为 null — 语义化版本号，用于展示以及匹配 Trace 中上报的版本；未指定时为 `null`，以 `version` 标识版本。
- `changeLog` (string) — 版本的变更说明，创建版本时填写。
- `optimizationVerification` (enum)，取值 `"manual"`、`"platform"` — 由优化候选发布的版本所采用的验证方式：`manual` 表示用户自行验证后确认发布，`platform` 表示由平台按来源实验复测。其他来源的版本省略此字段。
- `externalVerification` (`ExternalSkillVerification`) — 外部验证的登记结果，仅由优化候选发布的版本返回。
  - `status` (enum)，必填，取值 `"pending"`、`"passed"`、`"failed"` — 外部验证状态：`pending` 表示等待目标环境验证，`passed` 表示验证通过，`failed` 表示验证失败。
  - `verifiedAt` (string)，format date-time — 登记验证结果的时间。
  - `verifiedBy` (string) — 登记验证结果的用户标识。
  - `note` (string)，最大 2000 个字符 — 验证结果的补充说明。
- `author` (string)，可为 null — 版本作者的标识；未知时为 `null`。
- `usage` (object)，必填 — 该版本近 7 天的使用统计，基于已索引的 Trace 计算。
  - `calls7d` (integer)，必填，最小 0 — 近 7 天的调用次数。
  - `agents` (integer)，必填，最小 0 — 近 7 天调用过该版本的 Agent 数量。
  - `successRate` (number)，必填，范围 0 到 100，可为 null — 近 7 天的调用成功率，取值 0 到 100；没有已结束的调用时为 `null`。
  - `p95Latency` (number)，必填，最小 0，可为 null — 近 7 天调用耗时的 P95 分位数，单位为毫秒；没有可用耗时数据时为 `null`。
- `trend` (array of integer)，必填，范围 14 到 14 项 — 近 14 天每日调用次数，按日期从早到晚排列，共 14 项。
- `executions` (array of object)，必填，最大 30 项 — 最近 30 条执行摘要，按时间由近到远排列。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — 执行记录编号。
    - `time` (string)，必填，format date-time — 执行开始的时间。
    - `status` (enum)，必填，取值 `"success"`、`"failure"` — 执行状态：`success` 表示成功，`failure` 表示失败。
    - `latency` (number)，最小 0，可为 null — 执行耗时，单位为秒；无法计算时为 `null`。
    - `taskId` (string)，可为 null — 执行所属任务的编号；未关联任务时为 `null`。
    - `agent` (string)，可为 null — 执行该调用的 Agent 名称；未知时为 `null`。
    - `agentId` (string)，可为 null — 执行该调用的 Agent 编号；未知时为 `null`。
    - `input` (string)，可为 null — 调用的输入摘要；未记录时为 `null`。
    - `output` (string)，可为 null — 调用的输出摘要；未记录时为 `null`。
    - `traceId` (string)，可为 null — 关联的 Trace 编号；未关联时为 `null`。

## SkillLog（运行记录对象）

```json
{
  "id": "run-1",
  "createdAt": "2026-05-12T09:10:00.000Z",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "query": "为订单 SO-1024 选择发货仓库",
  "result": "华东仓",
  "reason": "目的地在上海，匹配华东仓",
  "version": 3,
  "routingStatus": "matched",
  "outcomeStatus": "available",
  "score": 95,
  "agent": "order-agent",
  "durationMs": 1800,
  "runStatus": "success"
}
```

### 属性

- `id` (string)，必填 — 运行记录编号。
- `createdAt` (string)，format date-time — 运行开始的时间。
- `traceId` (string) — 可访问的关联 Trace 编号。仅在能关联实际 Trace 时返回。
- `query` (string) — 触发该次调用的用户输入。
- `result` (string) — 该次调用的输出结果。
- `reason` (string) — 选用该 Skill 的理由。
- `version` (integer)，最小 0 — 实际执行的 Skill 版本号。
- `routingStatus` (enum)，必填，取值 `"matched"`、`"missed"`、`"unexpected"`、`"not_applicable"` — 路由状态：`matched` 表示该 Skill 被正确选中，`missed` 表示应选中但未选中，`unexpected` 表示不应选中却被选中，`not_applicable` 表示无法判定。
- `outcomeStatus` (enum)，必填，取值 `"available"`、`"pending"`、`"missing"` — 效果结论的可用状态：`available` 表示已有评测结论，`pending` 表示评测尚未完成，`missing` 表示没有评测结论。
- `score` (number) — 效果评测得分。
- `agent` (string) — 执行该次调用的 Agent 名称。
- `durationMs` (number)，最小 0 — 调用耗时，单位为毫秒；无法计算时省略。
- `runStatus` (enum)，取值 `"success"`、`"failed"`、`"pending"`、`"unknown"` — 执行状态：`success` 表示成功，`failed` 表示失败，`pending` 表示尚未结束，`unknown` 表示未知。

## 端点

### 列出 Skill

`GET /v1/projects/{projectId}/optimization/skills`

搜索名称或描述，按分类和来源筛选可见 Skill。使用 cursor 或历史列表的 page 和 pageSize 之一；按更新时间、名称及来源一致排序。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 所属项目编号
- `cursor` (string)，查询，最小 1 个字符 — 上一页返回的游标
- `search` (string)，查询，最大 100 个字符 — 按 Skill 名称或描述筛选，模糊匹配。
- `category` (string)，查询，最大 80 个字符 — 按分类筛选，取值为 Skill 的分类名称。
- `source` (enum)，查询，取值 `"all"`、`"uploaded"`、`"generated"` — 按来源筛选：`uploaded` 只列出上传的 Skill，`generated` 只列出生成的 Skill；`all` 或省略时列出全部。
- `page` (integer)，查询，最小 1，默认 `1` — 页码，从 1 开始，与 `cursor` 二选一。
- `pageSize` (integer)，查询，范围 1 到 36，默认 `9` — 每页返回的 Skill 数量，默认 9。

#### 返回

- `200` — 成功
  返回一个 [SkillCatalog](#skillcatalogskill-列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills?search=%E8%AE%A2%E5%8D%95&category=%E4%B8%9A%E5%8A%A1%E6%B5%81%E7%A8%8B&source=all&page=1&pageSize=9"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "name": "order-routing",
      "description": "根据订单来源、金额和目的地选择发货仓库，并生成发货单。",
      "category": "业务流程",
      "sourceOwner": null,
      "tags": [
        "订单",
        "发货"
      ],
      "author": null,
      "updatedAt": "2026-05-12T09:00:00.000Z",
      "activeVersion": 3,
      "versions": [
        {
          "version": 3,
          "createdAt": "2026-05-12T08:30:00.000Z",
          "changeLog": "补充偏远地区的运费说明。"
        },
        {
          "version": 4,
          "createdAt": "2026-05-12T09:00:00.000Z",
          "changeLog": "补充跨境订单的税费计算说明。",
          "optimizationVerification": "platform",
          "externalVerification": {
            "status": "pending"
          }
        }
      ]
    }
  ],
  "total": 12,
  "page": 1,
  "pageSize": 9,
  "pages": 2
}
```

### 按名称读取 Skill

`GET /v1/projects/{projectId}/optimization/skills/by-name`

在请求者可访问的项目下按名称读取 Skill 摘要及版本。previewVersion 搭配 sourceOwner 返回文件路径、大小和可执行标记。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，查询，必填，最小 1 个字符 — Skill 名称。

#### 返回

- `200` — Skill 摘要及版本
  返回一个 [SkillSummary](#skillsummaryskill-摘要对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/by-name?name=order-routing"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "order-routing",
  "description": "根据订单来源、金额和目的地选择发货仓库，并生成发货单。",
  "category": "业务流程",
  "sourceOwner": null,
  "tags": [
    "订单",
    "发货"
  ],
  "author": null,
  "updatedAt": "2026-05-12T09:00:00.000Z",
  "activeVersion": 3,
  "versions": [
    {
      "version": 3,
      "createdAt": "2026-05-12T08:30:00.000Z",
      "changeLog": "补充偏远地区的运费说明。"
    },
    {
      "version": 4,
      "createdAt": "2026-05-12T09:00:00.000Z",
      "changeLog": "补充跨境订单的税费计算说明。",
      "optimizationVerification": "platform",
      "externalVerification": {
        "status": "pending"
      }
    }
  ]
}
```

### 列出版本使用统计

`GET /v1/projects/{projectId}/optimization/skills/{name}/versions`

返回每个版本近 7 天调用量、Agent 数、成功率和 P95 延迟，近 14 天每日调用量，以及最近 30 条可见执行摘要。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。

#### 返回

- `200` — 请求成功
  返回一个对象，字段如下：
    - `versions` (array of [SkillVersionStatistics](#skillversionstatistics版本使用统计对象))，必填 — 该 Skill 各版本的使用统计，按版本号从大到小排列。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "versions": [
    {
      "version": 4,
      "createdAt": "2026-05-12T09:00:00.000Z",
      "changeLog": "补充跨境订单的税费计算说明。",
      "author": "ops@example.com",
      "usage": {
        "calls7d": 36,
        "agents": 2,
        "successRate": 100,
        "p95Latency": 1820.0
      },
      "trend": [
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        3,
        5,
        6,
        8,
        14
      ],
      "executions": []
    },
    {
      "version": 3,
      "createdAt": "2026-05-12T08:30:00.000Z",
      "changeLog": "补充偏远地区的运费说明。",
      "author": "ops@example.com",
      "usage": {
        "calls7d": 120,
        "agents": 4,
        "successRate": 91.7,
        "p95Latency": 2150.5
      },
      "trend": [
        8,
        9,
        7,
        10,
        12,
        11,
        6,
        9,
        10,
        8,
        11,
        9,
        10,
        9
      ],
      "executions": [
        {
          "id": "run-1",
          "time": "2026-05-12T09:10:00.000Z",
          "status": "success",
          "latency": 1.8,
          "taskId": "task-1",
          "agent": "order-agent",
          "agentId": "agent-1",
          "input": "为订单 SO-1024 选择发货仓库",
          "output": "华东仓",
          "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
        }
      ]
    }
  ]
}
```

### 读取版本文件

`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}`

管理页选择版本时可请求完整文件快照。

联调模式：EVALUATION_WORKBENCH_MOCK=1；仅限 Mock 样例 Skill 的内置版本。 OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 所属项目编号
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称
- `version` (integer)，路径，必填，format int32，最小 0 — Skill 版本号
- `includeFiles` (boolean)，查询 — 为 true 时额外返回版本号、当前生效版本及完整的文本文件映射。

#### 返回

- `200` — 成功
  返回一个 [SkillVersionFiles](#skillversionfiles版本文件对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions/3"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "skill": {
    "id": "skill-1",
    "revision": "v3",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
  "files": [
    "SKILL.md",
    "references/warehouses.md"
  ]
}
```

### 预览版本文件

`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/files/{path}`

读取指定版本中的单个文件。文本文件返回内容和字节大小，超过大小上限时截断并标记 `truncated`；二进制文件只返回大小。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 所属项目编号
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称
- `version` (integer)，路径，必填，format int32，最小 0 — Skill 版本号
- `path` (string)，路径，必填，最小 1 个字符 — Skill 内相对路径，作为一个路径参数整体编码。服务端解码一次，拒绝空、点、父目录、反斜线和控制字符。
- `sourceOwner` (string)，查询 — 明确选择 Skill 来源。空字符串表示公共来源。省略时按当前项目的默认规则解析。

#### 返回

- `200` — 成功
  返回一个 `SkillFile` 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions/3/files/references%2Fwarehouses.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "isText": true,
  "size": 84,
  "content": "# 仓库清单\n\n- 华东仓：上海、江苏、浙江\n- 华南仓：广东、广西",
  "truncated": false
}
```

### 列出运行记录

`GET /v1/projects/{projectId}/optimization/skills/logs`

读取当前调用者已索引的 Skill 关联运行记录，按时间由近到远返回。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `skill` (string)，查询，必填，最小 1 个字符 — Skill 名称。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 每页返回的记录数量，默认 50，最大 200。
- `cursor` (string)，查询，最小 1 个字符 — 上一页返回的游标 `nextCursor`；省略时从第一页开始。
- `version` (integer)，查询，最小 0 — 仅查看该版本的关联运行；省略则查看全部版本。

#### 返回

- `200` — 一页关联运行记录
  返回一个对象：`items` (array of [SkillLog](#skilllog运行记录对象))，`nextCursor` (string)，`total` (integer)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/logs?skill=order-routing&limit=50&cursor=run-51"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "run-1",
      "createdAt": "2026-05-12T09:10:00.000Z",
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
      "query": "为订单 SO-1024 选择发货仓库",
      "result": "华东仓",
      "reason": "目的地在上海，匹配华东仓",
      "version": 3,
      "routingStatus": "matched",
      "outcomeStatus": "available",
      "score": 95,
      "agent": "order-agent",
      "durationMs": 1800,
      "runStatus": "success"
    }
  ],
  "nextCursor": "run-51",
  "total": 60
}
```
