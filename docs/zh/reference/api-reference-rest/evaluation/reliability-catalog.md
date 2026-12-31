# 可靠性评测目录

## ReliabilityCatalog（可靠性评测目录对象）

```json
{
  "version": "1",
  "classes": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "defaults": [
        "60"
      ]
    }
  ],
  "conditions": [
    {
      "name": "订单路由评测",
      "class": "tool_failure",
      "hook": "before_tool_call",
      "summary": "执行成功，路由结果正确。"
    }
  ],
  "defaults": {
    "baselineRepeats": 1,
    "perturbedRepeats": 1,
    "perturbTools": [
      "http_request"
    ],
    "maxInjections": 1
  }
}
```

### 属性

- `version` (string)，必填 — 目录版本号。
- `classes` (array of object)，必填 — 故障类别列表。
  - 每一项：
    - `key` (string)，必填 — 标识键。
    - `label` (string)，必填 — 显示名称。
    - `defaults` (array of string)，必填 — 默认取值，键为参数名。
- `conditions` (array of object)，必填 — 故障条件列表。
  - 每一项：
    - `name` (string)，必填 — 名称。
    - `class` (string)，必填 — 所属故障类别的标识。
    - `hook` (string)，必填 — 注入故障时使用的钩子。
    - `summary` (string)，必填 — 摘要。
- `defaults` (object)，必填 — 默认取值，键为参数名。
  - `baselineRepeats` (integer)，必填，最小 1 — 基线组的默认重复次数。
  - `perturbedRepeats` (integer)，必填，最小 1 — 扰动组的默认重复次数。
  - `perturbTools` (array of string)，必填 — 默认允许扰动的工具列表。
  - `maxInjections` (integer)，必填，最小 1 — 单个用例的最大注入次数。

## FaultMode（故障模式对象）

```json
{
  "id": "1",
  "name": "订单路由评测",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "supportedPlatforms": [
    "opencode"
  ],
  "parameters": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "type": "string",
      "unit": "{call}"
    }
  ],
  "submodes": [
    {
      "id": "1",
      "name": "订单路由评测",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。"
    }
  ],
  "injectionMethod": "prompt",
  "injectionMethodLabel": "提示词注入"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 故障模式标识。
- `name` (string)，必填 — 故障模式名称。
- `description` (string)，必填 — 故障模式说明。
- `supportedPlatforms` (array of string)，必填 — 支持该故障模式的运行平台列表。
- `parameters` (array of object)，必填 — 故障参数定义列表。
  - 每一项：
    - `key` (string)，必填，范围 1 到 256 个字符 — 参数名。
    - `label` (string)，必填 — 参数显示名称。
    - `type` (enum)，必填，取值 `"integer"`、`"number"`、`"string"`、`"boolean"` — 参数类型。
    - `required` (boolean) — 该参数是否必填。
    - `min` (number) — 取值下限。
    - `max` (number) — 取值上限。
    - `unit` (string) — 参数单位。
- `submodes` (array of object)，必填 — 子模式列表。
  - 每一项：
    - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
    - `name` (string)，必填 — 名称。
    - `description` (string)，必填 — 说明。
- `injectionMethod` (string) — 注入方式的标识。
- `injectionMethodLabel` (string) — 注入方式的显示名称。
- `nameEn` (string) — 英文名称。

## 端点

### 读取可靠性评测扰动目录

`GET /v1/projects/{projectId}/evaluation/benchmark/reliability/catalog`

读取 Harbor 可靠性评测扰动大类、小类与默认配置目录。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。

#### 返回

- `200` — 成功
  返回一个 [ReliabilityCatalog](#reliabilitycatalog可靠性评测目录对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `503` — 可靠性扰动目录不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/benchmark/reliability/catalog"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "version": "1",
  "classes": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "defaults": [
        "60"
      ]
    }
  ],
  "conditions": [
    {
      "name": "订单路由评测",
      "class": "tool_failure",
      "hook": "before_tool_call",
      "summary": "执行成功，路由结果正确。"
    }
  ],
  "defaults": {
    "baselineRepeats": 1,
    "perturbedRepeats": 1,
    "perturbTools": [
      "http_request"
    ],
    "maxInjections": 1
  }
}
```

### 读取故障模式、子模式与所需参数

`GET /v1/platform/reliability/fault-modes`

读取故障模式、子模式与所需参数。

#### 参数

- `projectId` (string)，查询，必填，范围 1 到 256 个字符 — 项目编号。
- `platform` (string)，查询，匹配 `^[a-z][a-z0-9-]{0,63}$` — 运行平台标识，例如 `opencode`。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `items` (array of [FaultMode](#faultmode故障模式对象))，必填 — 当前页的记录列表。
    - `registryVersion` (string)，必填，范围 1 到 256 个字符 — 目录版本号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/platform/reliability/fault-modes?projectId=default&platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [],
  "registryVersion": "2026.05"
}
```
