# 平台用量统计

## UsageAccessResponse（用量统计权限对象）

```json
{
  "enabled": true,
  "isAdmin": true
}
```

### 属性

- `enabled` (boolean)，必填 — 是否启用了用量统计。
- `isAdmin` (boolean)，必填 — 当前身份是否为平台管理员。

## UsageSummaryResponse（用量统计汇总对象）

```json
{
  "range": "7",
  "from": "2026-05-06",
  "to": "2026-05-12",
  "kpis": {
    "users": 18,
    "uses": 412
  },
  "trend": [
    {
      "date": "2026-05-06",
      "uses": 52
    },
    {
      "date": "2026-05-12",
      "uses": 70
    }
  ],
  "features": [
    {
      "featureKey": "skill.generate",
      "label": "Skill 生成",
      "uses": 120,
      "users": 9
    }
  ]
}
```

### 属性

- `range` (`UsageRange`)，必填
- `from` (string)，必填，format date，可为 null — 统计起始日期；范围为全部时为 `null`。
- `to` (string)，必填，format date — 统计截止日期。
- `kpis` (object)，必填 — 汇总指标。
  - `users` (number)，必填 — 使用该功能的用户数。
  - `uses` (number)，必填 — 使用次数。
- `trend` (array of object)，必填 — 每日使用趋势。
  - 每一项：
    - `date` (string)，必填 — 日期。
    - `uses` (number)，必填 — 当日使用次数。
- `features` (array of object)，必填 — 各功能的使用情况。
  - 每一项：
    - `featureKey` (string)，必填 — 功能编号。
    - `label` (string)，必填 — 功能名称。
    - `uses` (number)，必填 — 使用次数。
    - `users` (number)，必填 — 使用该功能的用户数。

## UsageFeatureResponse（功能用量统计对象）

```json
{
  "featureKey": "skill.generate",
  "label": "Skill 生成",
  "range": "7",
  "kpis": {
    "users": 9,
    "uses": 120
  },
  "trend": [
    {
      "date": "2026-05-12",
      "uses": 20
    }
  ],
  "behaviorBreakdown": [
    {
      "eventKey": "skill.generate.started",
      "label": "开始生成",
      "count": 120
    },
    {
      "eventKey": "skill.generate.saved",
      "label": "保存 Skill",
      "count": 96
    }
  ]
}
```

### 属性

- `featureKey` (string)，必填 — 功能编号。
- `label` (string)，必填 — 功能名称。
- `range` (`UsageRange`)，必填
- `kpis` (object)，必填 — 汇总指标。
  - `users` (number)，必填 — 使用该功能的用户数。
  - `uses` (number)，必填 — 使用次数。
- `trend` (array of object)，必填 — 每日使用趋势。
  - 每一项：
    - `date` (string)，必填 — 日期。
    - `uses` (number)，必填 — 当日使用次数。
- `behaviorBreakdown` (array of object)，必填 — 按行为（事件）的分布。
  - 每一项：
    - `eventKey` (string)，必填 — 事件编号。
    - `label` (string)，必填 — 行为的显示名称。
    - `count` (number)，必填 — 次数。

## ClientUsageEvent（客户端用量事件对象）

```json
{
  "eventId": "evt-1",
  "occurredAt": "2026-05-12T09:10:00.000Z",
  "featureKey": "skill.generate",
  "eventKey": "skill.generate.started",
  "route": "/v1/platform/skill-generator/sessions"
}
```

### 属性

- `eventId` (string)，必填，范围 1 到 64 个字符 — 事件编号，用于去重。
- `occurredAt` (string)，format date-time — 事件发生的时间；省略时以服务端时间为准。
- `featureKey` (string)，必填，范围 1 到 64 个字符 — 功能编号。
- `eventKey` (string)，必填，范围 1 到 64 个字符 — 事件编号。
- `route` (string) — 触发事件的接口路径。

## 端点

### 读取统计启用状态及当前身份的管理员资格

`GET /v1/access/admin/usage/access`

读取平台的用量统计启用状态，以及当前身份是否具有管理员资格。

#### 返回

- `200` — 状态与资格均由平台解析。
  返回一个 [UsageAccessResponse](#usageaccessresponse用量统计权限对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 过滤条件无效。
  - `401` — 需要有效的项目凭据。
  - `403` — 没有该功能的权限。

#### 示例

```sh
curl "https://<平台地址>/v1/access/admin/usage/access"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "enabled": true,
  "isAdmin": true
}
```

### 读取平台有效使用统计

`GET /v1/access/admin/usage/summary`

服务端校验平台管理员权限。日聚合采用 Asia/Shanghai。

#### 参数

- `range` (enum)，查询，取值 `"7"`、`"30"`、`"90"`、`"all"`，默认 `"7"` — 统计范围：`7`、`30`、`90` 表示最近的天数，`all` 表示全部。

#### 返回

- `200` — 平台用量汇总。
  返回一个 [UsageSummaryResponse](#usagesummaryresponse用量统计汇总对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 过滤条件无效。
  - `401` — 需要有效的项目凭据。
  - `403` — 没有该功能的权限。

#### 示例

```sh
curl "https://<平台地址>/v1/access/admin/usage/summary?range=7"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "range": "7",
  "from": "2026-05-06",
  "to": "2026-05-12",
  "kpis": {
    "users": 18,
    "uses": 412
  },
  "trend": [
    {
      "date": "2026-05-06",
      "uses": 52
    },
    {
      "date": "2026-05-12",
      "uses": 70
    }
  ],
  "features": [
    {
      "featureKey": "skill.generate",
      "label": "Skill 生成",
      "uses": 120,
      "users": 9
    }
  ]
}
```

### 读取单项功能的使用趋势与行为分布

`GET /v1/access/admin/usage/features/{featureKey}`

服务端校验平台管理员权限，使用已登记的功能编号进行查询。

#### 参数

- `range` (enum)，查询，取值 `"7"`、`"30"`、`"90"`、`"all"`，默认 `"7"` — 统计范围：`7`、`30`、`90` 表示最近的天数，`all` 表示全部。
- `featureKey` (string)，路径，必填，最小 1 个字符 — 功能编号，取值为用量汇总中列出的 `featureKey`。

#### 返回

- `200` — 功能用量与行为明细。
  返回一个 [UsageFeatureResponse](#usagefeatureresponse功能用量统计对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 过滤条件无效。
  - `401` — 需要有效的项目凭据。
  - `403` — 没有该功能的权限。

#### 示例

```sh
curl "https://<平台地址>/v1/access/admin/usage/features/skill.generate?range=7"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "featureKey": "skill.generate",
  "label": "Skill 生成",
  "range": "7",
  "kpis": {
    "users": 9,
    "uses": 120
  },
  "trend": [
    {
      "date": "2026-05-12",
      "uses": 20
    }
  ],
  "behaviorBreakdown": [
    {
      "eventKey": "skill.generate.started",
      "label": "开始生成",
      "count": 120
    },
    {
      "eventKey": "skill.generate.saved",
      "label": "保存 Skill",
      "count": 96
    }
  ]
}
```

### 记录客户端语义操作事件

`POST /v1/access/usage/events`

从已验证的身份获取调用者。仅接收登记为客户端可提交的事件键，批量最多 50 项。错误事件或队列满时计入 dropped。关闭统计时返回 202 和两个 0。

#### 参数

- 请求体（JSON，必填）：
  - `events` (array of [ClientUsageEvent](#clientusageevent客户端用量事件对象))，必填，最大 50 项 — 事件列表，单次最多 50 项。

#### 返回

- `202` — 批次已处理
  返回一个对象，字段如下：
    - `accepted` (integer)，必填，最小 0 — 已受理的事件数。
    - `dropped` (integer)，必填，最小 0 — 被丢弃的事件数。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/access/usage/events"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "events": [
      {
        "eventId": "evt-1",
        "occurredAt": "2026-05-12T09:10:00.000Z",
        "featureKey": "skill.generate",
        "eventKey": "skill.generate.started",
        "route": "/v1/platform/skill-generator/sessions"
      }
    ]
  }'
```

响应：

```json
{
  "accepted": 1,
  "dropped": 0
}
```
