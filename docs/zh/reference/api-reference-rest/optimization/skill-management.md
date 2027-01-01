# Skill 管理

对当前调用者可管理的 Skill 执行写操作：上传 Skill 文件夹或为已有 Skill 上传新版本，用 SKILL.md 文本创建版本，激活版本，更新启用标记，以及删除 Skill 或版本。能否管理以 `SkillSummary` 的 `canManage` 为准。

## SkillDirectory（上传目录对象）

```json
{
  "files": [
    "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
    "# 仓库清单\n\n- 华东仓：上海、江苏、浙江\n- 华南仓：广东、广西"
  ],
  "paths": [
    "SKILL.md",
    "references/warehouses.md"
  ]
}
```

### 属性

- `files` (array of string)，必填，最小 1 项 — Skill 文件夹中各文件的内容，与 `paths` 按下标一一对应；须包含根目录下的 `SKILL.md`。
- `paths` (array of string)，必填，最小 1 项 — 与 files 一一对应。所有路径来自同一个相对根目录，无重复路径，包含根目录下的 SKILL.md。
- `targetSkillName` (string)，最小 1 个字符 — 更新已有 Skill 时使用其名称；上传包中的名称必须匹配。省略时创建新 Skill。
- `activate` (boolean) — 同一次写入激活导入的版本；默认沿用普通上传规则。

## SkillVersionRef（版本引用对象）

```json
{
  "name": "order-routing",
  "version": 4,
  "isUploaded": true
}
```

### 属性

- `name` (string)，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，必填，最小 0 — 本次操作创建或激活的版本号。
- `isUploaded` (boolean) — Skill 的启用标记；为 `true` 表示已启用。

## 端点

### 删除 Skill

`DELETE /v1/projects/{projectId}/optimization/skills`

删除指定的 Skill 及其全部版本。只能删除当前调用者有权管理的 Skill。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，查询，必填，最小 1 个字符 — 要删除的 Skill 名称。

#### 返回

- `204` — 已删除 Skill
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 上传 Skill 文件夹

`POST /v1/projects/{projectId}/optimization/skills/upload`

自动化调用方从本机目录读取文件，按相对路径上传。activate=true 时在创建版本的同时激活，用于自动导入。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，最大 256 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：

#### 返回

- `201` — 已创建版本
  返回一个 [SkillVersionRef](#skillversionref版本引用对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/upload"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "order-routing",
  "version": 4,
  "isUploaded": true
}
```

### 激活版本

`POST /v1/projects/{projectId}/optimization/skills/{name}/activate`

在一次写入中激活并可选标记同步。自动推送省略 version 时激活最新版本并设置 sync=true；外部验证未通过时返回 409。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；工作区内激活已登记版本；联动外部同步暂不可用。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- 请求体（JSON，必填）：
  - `version` (integer)，最小 0 — 省略时选择当前最新版本。填 0 表示初始版本。
  - `sync` (boolean) — 是否同时标记该 Skill 为启用并同步。

#### 返回

- `200` — 已激活版本
  返回一个 [SkillVersionRef](#skillversionref版本引用对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/activate"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "version": 3,
    "sync": true
  }'
```

响应：

```json
{
  "name": "order-routing",
  "version": 4,
  "isUploaded": true
}
```

### 更新启用标记

`POST /v1/projects/{projectId}/optimization/skills/{name}/toggle`

设置指定 Skill 的启用标记。停用后该 Skill 不再被新会话加载。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- 请求体（JSON，必填）：
  - `isUploaded` (boolean)，必填 — 要设置的启用标记；为 `true` 表示启用该 Skill。

#### 返回

- `204` — 已更新启用标记
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/toggle"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "isUploaded": true
  }'
```

### 创建文本版本

`POST /v1/projects/{projectId}/optimization/skills/{name}/versions`

用传入的 `SKILL.md` 内容为指定 Skill 创建新版本。新版本默认不激活。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，最大 256 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `content` (string)，必填，最小 1 个字符 — 新版本的 `SKILL.md` 文件内容。
  - `changeLog` (string) — 新版本的变更说明。

#### 返回

- `201` — 已创建版本
  返回一个 [SkillVersionRef](#skillversionref版本引用对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
    "changeLog": "补充偏远地区的运费说明。"
  }'
```

响应：

```json
{
  "name": "order-routing",
  "version": 5,
  "isUploaded": true
}
```

### 删除版本

`DELETE /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}`

删除指定版本；若是激活版本，服务端判断能否切换到有效版本。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。

#### 返回

- `204` — 指定版本已删除
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。
