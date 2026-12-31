# 执行标签绑定

## TagBindings（执行标签绑定对象）

```json
{
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    },
    {
      "id": "tag-2",
      "name": "urgent",
      "kind": "business",
      "color": "#e5484d"
    }
  ]
}
```

### 属性

- `tags` (array of [ExecutionTag](common.md#executiontag执行标签对象))，必填 — 当前绑定的标签列表。

## TagIds（标签编号列表对象）

```json
{
  "tagIds": [
    "tag-1"
  ]
}
```

### 属性

- `tagIds` (array of string)，必填 — 要绑定的标签编号列表。

## 端点

### 读取当前项目内执行的绑定标签

`GET /v1/projects/{projectId}/observation/executions/{executionId}/tags`

读取当前项目内执行的绑定标签。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 更新或读取后的执行标签
  返回一个 [TagBindings](#tagbindings执行标签绑定对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/executions/exec-1/tags"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    },
    {
      "id": "tag-2",
      "name": "urgent",
      "kind": "business",
      "color": "#e5484d"
    }
  ]
}
```

### 绑定指定标签并保留原标签

`POST /v1/projects/{projectId}/observation/executions/{executionId}/tags`

绑定指定标签并保留原标签。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- 请求体（JSON，必填）：[TagIds](#tagids标签编号列表对象)，属性见上文。

#### 返回

- `200` — 更新或读取后的执行标签
  返回一个 [TagBindings](#tagbindings执行标签绑定对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/executions/exec-1/tags"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "tagIds": [
      "tag-1"
    ]
  }'
```

响应：

```json
{
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    },
    {
      "id": "tag-2",
      "name": "urgent",
      "kind": "business",
      "color": "#e5484d"
    }
  ]
}
```

### 替换执行的完整标签列表，空数组清除全部绑定

`PUT /v1/projects/{projectId}/observation/executions/{executionId}/tags`

替换执行的完整标签列表，空数组清除全部绑定。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- 请求体（JSON，必填）：[TagIds](#tagids标签编号列表对象)，属性见上文。

#### 返回

- `200` — 更新或读取后的执行标签
  返回一个 [TagBindings](#tagbindings执行标签绑定对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/observation/executions/exec-1/tags"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "tagIds": [
      "tag-1"
    ]
  }'
```

响应：

```json
{
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    },
    {
      "id": "tag-2",
      "name": "urgent",
      "kind": "business",
      "color": "#e5484d"
    }
  ]
}
```

### 解除指定标签与该执行的绑定

`DELETE /v1/projects/{projectId}/observation/executions/{executionId}/tags`

解除指定标签与该执行的绑定。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- `tagId` (string)，查询，必填，最小 1 个字符 — 解除绑定的精确标签编号

#### 返回

- `200` — 更新或读取后的执行标签
  返回一个 [TagBindings](#tagbindings执行标签绑定对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/observation/executions/exec-1/tags?tagId=tag-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    },
    {
      "id": "tag-2",
      "name": "urgent",
      "kind": "business",
      "color": "#e5484d"
    }
  ]
}
```
