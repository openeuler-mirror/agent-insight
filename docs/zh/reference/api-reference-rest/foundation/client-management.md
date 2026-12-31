# 客户端管理

## Client（客户端对象）

```json
{
  "id": "client-7f3a",
  "name": "构建机-1",
  "hostname": "build-host-1",
  "status": "online",
  "lastSeenAt": "2026-05-12T09:10:00.000Z",
  "agentVersion": "1.4.0",
  "legacy": false,
  "platforms": [
    {
      "id": "opencode",
      "version": "1.0.0",
      "models": [
        "gpt-4o-mini"
      ]
    }
  ]
}
```

### 属性

- `id` (string)，必填 — 客户端编号。
- `name` (string)，必填 — 客户端名称。
- `hostname` (string)，必填，可为 null — 主机名；未知时为 `null`。
- `status` (enum)，必填，取值 `"online"`、`"offline"`、`"unbound"` — 在线状态：`online` 在线，`offline` 离线，`unbound` 未绑定。
- `lastSeenAt` (string)，必填，format date-time — 最近一次上报的时间。
- `agentVersion` (string)，可为 null — 客户端版本号；未知时为 `null`。
- `legacy` (boolean) — 是否为旧版客户端。
- `platforms` (array of object)，必填 — 客户端上报的平台列表。
  - 每一项：
    - `id` (string)，必填 — 平台标识。
    - `version` (string) — 平台版本号。
    - `models` (array of string) — 平台可用的模型列表。

## ClientPage（客户端分页对象）

```json
{
  "items": [
    {
      "id": "client-7f3a",
      "name": "构建机-1",
      "hostname": "build-host-1",
      "status": "online",
      "lastSeenAt": "2026-05-12T09:10:00.000Z",
      "agentVersion": "1.4.0",
      "legacy": false,
      "platforms": [
        {
          "id": "opencode",
          "version": "1.0.0",
          "models": [
            "gpt-4o-mini"
          ]
        }
      ]
    }
  ],
  "page": 1,
  "pageSize": 20,
  "total": 1
}
```

### 属性

- `items` (array of [Client](#client客户端对象))，必填 — 当前页的客户端列表。
- `page` (integer)，必填，最小 1 — 当前页码，从 1 开始。
- `pageSize` (integer)，必填，范围 1 到 100 — 每页返回的客户端数量。
- `total` (integer)，必填，最小 0 — 符合条件的客户端总数。

## RasField（RAS 配置字段对象）

```json
{
  "key": "timeoutSeconds",
  "label": "超时时间",
  "type": "integer",
  "required": true,
  "min": 1,
  "max": 600,
  "description": "工具调用的超时时间，单位为秒。",
  "labelZh": "超时时间"
}
```

### 属性

- `key` (string)，必填 — 字段键。
- `label` (string)，必填 — 字段的显示名称。
- `type` (enum)，必填，取值 `"boolean"`、`"integer"`、`"number"`、`"string"`、`"enum"` — 字段类型。
- `format` (enum)，取值 `"http-url"` — 字段格式，`http-url` 表示 HTTP(S) 地址。
- `required` (boolean) — 是否必填。
- `min` (number) — 最小值。
- `max` (number) — 最大值。
- `description` (string) — 字段说明。
- `options` (array of string) — 枚举字段的候选值。
- `labelZh` (string) — 字段的中文显示名称。

## RasScalar（RAS 标量值对象）

配置字段支持布尔、数字、文本和空值。

```json
60
```

### 属性

- 情况 1：
- 或 情况 2：
- 或 情况 3：

## RasSchema（RAS 配置 Schema 对象）

```json
{
  "platform": "opencode",
  "schemaVersion": "1",
  "configVersion": "3",
  "title": "OpenCode RAS 配置",
  "defaults": {
    "general.timeoutSeconds": 60
  },
  "sections": [
    {
      "key": "general",
      "title": "General",
      "description": "通用设置。",
      "enabledField": "enabled",
      "fields": [
        {
          "key": "timeoutSeconds",
          "label": "超时时间",
          "type": "integer"
        }
      ],
      "titleZh": "通用"
    }
  ]
}
```

### 属性

- `platform` (`RasPlatform`)，必填
- `schemaVersion` (string) — 配置结构版本号。
- `configVersion` (string)，必填 — 平台内置配置的版本号。
- `title` (string)，必填 — 配置 Schema 的标题。
- `defaults` (object，值为 [RasScalar](#rasscalarras-标量值对象))，必填 — 平台默认配置，键为字段路径。
- `sections` (array of [RasSection](#rassectionras-配置分组对象))，必填 — 配置分组列表。

## RasSection（RAS 配置分组对象）

```json
{
  "key": "general",
  "title": "General",
  "description": "通用设置。",
  "enabledField": "enabled",
  "fields": [
    {
      "key": "timeoutSeconds",
      "label": "超时时间",
      "type": "integer"
    }
  ],
  "titleZh": "通用"
}
```

### 属性

- `key` (string)，必填 — 分组键。
- `title` (string)，必填 — 分组标题。
- `description` (string) — 分组说明。
- `enabledField` (string) — 控制该分组是否生效的字段键。
- `fields` (array of [RasField](#rasfieldras-配置字段对象))，必填 — 分组内的字段列表。
- `titleZh` (string) — 分组的中文标题。

## RasConfig（客户端 RAS 配置对象）

```json
{
  "clientId": "client-7f3a",
  "platform": "opencode",
  "schemaVersion": "1",
  "builtinConfigVersion": "3",
  "revision": 2,
  "overrideDiff": {
    "general.timeoutSeconds": 90
  },
  "effectiveConfig": {
    "general.timeoutSeconds": 90
  },
  "fieldSources": {
    "general.timeoutSeconds": "client_override"
  },
  "delivery": {
    "status": "saved",
    "configRef": "cfg-1",
    "configVersion": "3",
    "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "loadedAt": "2026-05-12T09:10:00.000Z"
  }
}
```

### 属性

- `clientId` (string)，必填 — 配置所属的客户端编号。
- `platform` (`RasPlatform`)，必填
- `schemaVersion` (string) — 配置结构版本号。
- `builtinConfigVersion` (string) — 内置配置的版本号。
- `revision` (integer)，必填，最小 0 — 配置修订号，每次修改后递增。
- `overrideDiff` (object，值为 [RasScalar](#rasscalarras-标量值对象)) — 相对内置默认配置的覆盖内容，键为字段路径。
- `effectiveConfig` (object，值为 [RasScalar](#rasscalarras-标量值对象) 或 object)，必填 — 按字段路径展开为嵌套对象。
- `fieldSources` (object，值为 enum)，必填 — 各字段取值的来源，键为字段路径。
- `delivery` (`RasDelivery`)，必填
  - `status` (enum)，必填，取值 `"saved"`、`"sync_pending"`、`"sync_notified"`、`"pulling"`、`"written"`、`"ras_loaded"`、`"notify_failed"`、`"pull_failed"`、`"write_failed"`、`"load_failed"`、`"version_mismatch"`
  - `configRef` (string)，可为 null
  - `configVersion` (string)，可为 null
  - `checksum` (string)，可为 null
  - `commandId` (string)，可为 null
  - `deliveryId` (string)，可为 null
  - `pulledAt` (string)，format date-time，可为 null
  - `writtenAt` (string)，format date-time，可为 null
  - `loadedAt` (string)，format date-time，可为 null
  - `error` (object)

## RasDeliveryError（RAS 投递错误对象）

```json
{
  "code": "DEVICE_OFFLINE",
  "message": "设备离线，无法投递配置。"
}
```

### 属性

- `code` (string)，必填 — 错误码。
- `message` (string)，必填 — 错误说明。

## RasConfigMutation（RAS 配置变更结果对象）

```json
{
  "revision": 3,
  "status": "sync_pending",
  "saved": true,
  "configRef": "cfg-1",
  "configVersion": "4",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "commandId": "cmd-9",
  "deliveryId": "dlv-3"
}
```

### 属性

- `revision` (integer)，必填，最小 0 — 配置修订号，每次修改后递增。
- `status` (enum)，必填，取值 `"saved"`、`"sync_pending"`、`"sync_notified"`、`"pulling"`、`"written"`、`"ras_loaded"`、`"notify_failed"`、`"pull_failed"`、`"write_failed"`、`"load_failed"`、`"version_mismatch"` — 投递状态：`saved` 已保存，`sync_pending` 等待同步，`sync_notified` 已通知设备，`pulling` 设备拉取中，`written` 已写入设备，`ras_loaded` 已被 RAS 加载，`notify_failed` 通知失败，`pull_failed` 拉取失败，`write_failed` 写入失败，`load_failed` 加载失败，`version_mismatch` 版本不一致。
- `saved` (boolean) — 本次操作是否已保存。
- `configRef` (string) — 配置引用标识，设备据此领取配置。
- `configVersion` (string) — 配置版本号。
- `checksum` (string) — 配置内容的校验值。
- `commandId` (string)，可为 null — 用于通知设备的命令编号；未通知时为 `null`。
- `deliveryId` (string) — 投递标识。
- `sync` (object) — 同步结果。
  - `status` (enum)，必填，取值 `"failed"` — 同步状态，固定为 `failed`。
  - `error` ([RasDeliveryError](#rasdeliveryerrorras-投递错误对象))，必填

## RasSyncResult（配置同步结果对象）

```json
{
  "status": "sync_notified",
  "deliveryId": "dlv-3",
  "commandId": "cmd-9",
  "configRef": "cfg-1",
  "configVersion": "4"
}
```

### 属性

- `status` (enum)，必填，取值 `"saved"`、`"sync_pending"`、`"sync_notified"`、`"pulling"`、`"written"`、`"ras_loaded"`、`"notify_failed"`、`"pull_failed"`、`"write_failed"`、`"load_failed"`、`"version_mismatch"` — 投递状态：`saved` 已保存，`sync_pending` 等待同步，`sync_notified` 已通知设备，`pulling` 设备拉取中，`written` 已写入设备，`ras_loaded` 已被 RAS 加载，`notify_failed` 通知失败，`pull_failed` 拉取失败，`write_failed` 写入失败，`load_failed` 加载失败，`version_mismatch` 版本不一致。
- `deliveryId` (string)，可为 null — 投递标识；尚未投递时为 `null`。
- `commandId` (string)，可为 null — 用于通知设备的命令编号；尚未通知时为 `null`。
- `configRef` (string) — 配置引用标识。
- `configVersion` (string) — 配置版本号。

## 端点

### 查询调用者有权查看的客户端

`GET /v1/platform/reliability/clients`

根据已验证身份确定可见范围，按最近上报时间降序排列，同时间按客户端编号排序。

#### 参数

- `keyword` (string)，查询，最大 200 个字符 — 按客户端名称或主机名搜索
- `status` (enum)，查询，取值 `"online"`、`"offline"`、`"unbound"` — 按在线状态筛选
- `page` (integer)，查询，最小 1，默认 `1` — 页码从 1 开始
- `pageSize` (integer)，查询，范围 1 到 100，默认 `20` — 每页条数

#### 返回

- `200` — 客户端分页
  返回一个 [ClientPage](#clientpage客户端分页对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/reliability/clients?keyword=build&status=online&page=1&pageSize=20"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "client-7f3a",
      "name": "构建机-1",
      "hostname": "build-host-1",
      "status": "online",
      "lastSeenAt": "2026-05-12T09:10:00.000Z",
      "agentVersion": "1.4.0",
      "legacy": false,
      "platforms": [
        {
          "id": "opencode",
          "version": "1.0.0",
          "models": [
            "gpt-4o-mini"
          ]
        }
      ]
    }
  ],
  "page": 1,
  "pageSize": 20,
  "total": 1
}
```

### 读取平台内置 RAS 配置 Schema

`GET /v1/platform/reliability/config-schemas/{platform}`

读取平台内置 RAS 配置 Schema。

#### 参数

- `platform` (`RasPlatform`)，路径，必填 — Agent 运行平台标识。

#### 返回

- `200` — 可编辑字段、分组和平台默认值
  返回一个 [RasSchema](#rasschemaras-配置-schema-对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/reliability/config-schemas/opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "platform": "opencode",
  "schemaVersion": "1",
  "configVersion": "3",
  "title": "OpenCode RAS 配置",
  "defaults": {
    "general.timeoutSeconds": 60
  },
  "sections": [
    {
      "key": "general",
      "title": "General",
      "description": "通用设置。",
      "enabledField": "enabled",
      "fields": [
        {
          "key": "timeoutSeconds",
          "label": "超时时间",
          "type": "integer"
        }
      ],
      "titleZh": "通用"
    }
  ]
}
```

### 读取客户端当前生效配置及投递状态

`GET /v1/platform/reliability/clients/{clientId}/config`

读取指定客户端在某一平台上的生效配置、各字段取值来源和最近的投递状态。

#### 参数

- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `platform` (`RasPlatform`)，查询，必填 — 配置所属的 Agent 运行平台标识。

#### 返回

- `200` — 配置、来源和同步状态
  返回一个 [RasConfig](#rasconfig客户端-ras-配置对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/reliability/clients/client-7f3a/config?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "clientId": "client-7f3a",
  "platform": "opencode",
  "schemaVersion": "1",
  "builtinConfigVersion": "3",
  "revision": 2,
  "overrideDiff": {
    "general.timeoutSeconds": 90
  },
  "effectiveConfig": {
    "general.timeoutSeconds": 90
  },
  "fieldSources": {
    "general.timeoutSeconds": "client_override"
  },
  "delivery": {
    "status": "saved",
    "configRef": "cfg-1",
    "configVersion": "3",
    "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "loadedAt": "2026-05-12T09:10:00.000Z"
  }
}
```

### 保存客户端的平台覆盖设置

`PUT /v1/platform/reliability/clients/{clientId}/config`

保存客户端在某一平台上的覆盖设置。请求携带读取时的修订号，修订号不一致时返回 409；`sync` 为 `true` 时同时通知设备同步。

#### 参数

- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `platform` (`RasPlatform`)，查询，必填 — 配置所属的 Agent 运行平台标识。
- 请求体（JSON，必填）：
  - `expectedRevision` (integer)，必填，最小 0 — 读取到的修订号。保存前若已有更新，返回 409。
  - `overrideDiff` (object，值为 [RasScalar](#rasscalarras-标量值对象))，必填 — 按内置 Schema 允许的扁平字段，提交全部覆盖值。
  - `sync` (boolean)，必填 — 保存后发布配置并通知设备。

#### 返回

- `200` — 已保存，或已保存且通知失败
  返回一个 [RasConfigMutation](#rasconfigmutationras-配置变更结果对象) 对象。
- `202` — 已保存并提交设备同步
  返回一个 [RasConfigMutation](#rasconfigmutationras-配置变更结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 配置已更新，请重新读取最新版本。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/platform/reliability/clients/client-7f3a/config?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "expectedRevision": 2,
    "overrideDiff": {
      "general.timeoutSeconds": 90
    },
    "sync": true
  }'
```

响应：

```json
{
  "revision": 3,
  "status": "saved",
  "saved": true,
  "configRef": "cfg-1",
  "configVersion": "4",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "commandId": null,
  "deliveryId": "dlv-3"
}
```

### 移除平台配置覆盖并恢复默认

`DELETE /v1/platform/reliability/clients/{clientId}/config`

移除客户端在某一平台上的覆盖设置并恢复默认；指定 `path` 时只清除一个字段。`sync` 为 `true` 时同时通知设备同步。

#### 参数

- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `platform` (`RasPlatform`)，查询，必填 — 配置所属的 Agent 运行平台标识。
- `expectedRevision` (integer)，查询，必填，最小 0 — 从当前配置读取的修订号。
- `path` (string)，查询，最小 1 个字符 — 指定时只清除一个字段的覆盖。
- `sync` (boolean)，查询，默认 `false` — 是否同时通知设备同步最新配置，默认 `false`。

#### 返回

- `200` — 已删除指定覆盖
  返回一个 [RasConfigMutation](#rasconfigmutationras-配置变更结果对象) 对象。
- `202` — 已移除覆盖并提交设备同步
  返回一个 [RasConfigMutation](#rasconfigmutationras-配置变更结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 配置已更新，请重新读取最新版本。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/platform/reliability/clients/client-7f3a/config?platform=opencode&expectedRevision=2&path=general.timeoutSeconds&sync=True"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "revision": 3,
  "status": "saved",
  "saved": true,
  "configRef": "cfg-1",
  "configVersion": "4",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "commandId": null,
  "deliveryId": "dlv-3"
}
```

### 通知设备同步已保存的平台配置

`POST /v1/platform/reliability/clients/{clientId}/config/sync`

通知设备同步已保存的平台配置，返回投递标识；实际同步状态通过配置接口读取。

#### 参数

- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `platform` (`RasPlatform`)，查询，必填 — 配置所属的 Agent 运行平台标识。
- 请求体（JSON）：
  - `configRef` (string) — 同步属于该客户端与平台的指定快照。省略时取当前已保存配置。

#### 返回

- `202` — 已提交同步，实际状态可从配置接口读取。
  返回一个 [RasSyncResult](#rassyncresult配置同步结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/reliability/clients/client-7f3a/config/sync?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "configRef": "cfg-1"
  }'
```

响应：

```json
{
  "status": "sync_notified",
  "deliveryId": "dlv-3",
  "commandId": "cmd-9",
  "configRef": "cfg-1",
  "configVersion": "4"
}
```
