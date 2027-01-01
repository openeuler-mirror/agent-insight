# 标签管理

## Tag（标签对象）

```json
{
  "name": "v3",
  "kind": "version",
  "description": "第 3 个稳定版本",
  "color": "#2f6fed",
  "id": "tag-1",
  "usageCount": 12
}
```

### 属性

- `name` (string)，必填，最小 1 个字符 — 标签名称。
- `kind` (enum)，必填，取值 `"version"`、`"business"` — 标签类型：`version` 为版本标签，`business` 为业务标签。
- `description` (string)，必填，可为 null — 标签说明；未填写时为 `null`。
- `color` (string)，必填，匹配 `^#[a-fA-F0-9]{6}$` — 显示颜色，十六进制颜色值。
- `id` (string)，必填 — 标签编号。
- `usageCount` (integer)，必填，最小 0 — 使用该标签的 Trace 数量。

## TagDraft（标签草稿对象）

```json
{
  "name": "v3",
  "kind": "version",
  "description": "第 3 个稳定版本",
  "color": "#2f6fed"
}
```

### 属性

- `name` (string)，必填，最小 1 个字符 — 标签名称。
- `kind` (enum)，必填，取值 `"version"`、`"business"` — 标签类型：`version` 为版本标签，`business` 为业务标签。
- `description` (string)，必填，可为 null — 标签说明；未填写时为 `null`。
- `color` (string)，必填，匹配 `^#[a-fA-F0-9]{6}$` — 显示颜色，十六进制颜色值。

## 端点

### 列出项目可见标签

`GET /v1/projects/{projectId}/observation/tags`

列出项目可见标签。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 列出项目可见标签
  返回一个对象，字段如下：
    - `items` (array of [Tag](#tag标签对象))，必填 — 项目可见的标签列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/tags"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "name": "v3",
      "kind": "version",
      "description": "第 3 个稳定版本",
      "color": "#2f6fed",
      "id": "tag-1",
      "usageCount": 12
    }
  ]
}
```

### 新建标签

`POST /v1/projects/{projectId}/observation/tags`

新建标签。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[TagDraft](#tagdraft标签草稿对象)，属性见上文。

#### 返回

- `201` — 新建标签
  返回一个 [Tag](#tag标签对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/tags"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "name": "v3",
    "kind": "version",
    "description": "第 3 个稳定版本",
    "color": "#2f6fed"
  }'
```

响应：

```json
{
  "name": "v3",
  "kind": "version",
  "description": "第 3 个稳定版本",
  "color": "#2f6fed",
  "id": "tag-1",
  "usageCount": 12
}
```

### 更新标签

`PUT /v1/projects/{projectId}/observation/tags/{id}`

更新标签。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `id` (string)，路径，必填，最小 1 个字符 — 标签编号。
- 请求体（JSON，必填）：[TagDraft](#tagdraft标签草稿对象)，属性见上文。

#### 返回

- `200` — 更新标签
  返回一个 [Tag](#tag标签对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/observation/tags/tag-1"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "name": "v3",
    "kind": "version",
    "description": "第 3 个稳定版本",
    "color": "#2f6fed"
  }'
```

响应：

```json
{
  "name": "v3",
  "kind": "version",
  "description": "第 3 个稳定版本",
  "color": "#2f6fed",
  "id": "tag-1",
  "usageCount": 12
}
```

### 删除标签及当前项目的标签绑定

`DELETE /v1/projects/{projectId}/observation/tags/{id}`

删除标签及当前项目的标签绑定。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `id` (string)，路径，必填，最小 1 个字符 — 标签编号。

#### 返回

- `204` — 删除标签及当前项目的标签绑定
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。
