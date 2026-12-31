# 生成附件

参考资料是上传到生成会话的文本文件，生成时作为模型的输入引用。上传按文件逐个返回结果，部分文件失败不影响其他文件；删除参考资料时同时删除由它衍生的文本。

## AttachmentRequest（上传参考资料请求对象）

```json
{
  "threadId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "files": [
    "订单路由规则.md"
  ]
}
```

### 属性

- `threadId` (string)，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `files` (array of string)，必填，范围 1 到 10 项 — 单文件不超过 10 MiB。单一会话最多保留 50 个附件，超过或处理失败时返回对应错误。

## Attachment（参考资料对象）

```json
{
  "name": "订单路由规则.md",
  "size": 1840,
  "relPath": "attachments/订单路由规则.md",
  "textRelPath": "attachments/订单路由规则.txt",
  "mime": "text/markdown",
  "mtimeMs": 1765435200000
}
```

### 属性

- `name` (string)，必填，最小 1 个字符 — 参考资料的文件名，在会话内唯一。
- `size` (integer)，必填，最小 0 — 文件的字节大小。
- `relPath` (string)，必填，最小 1 个字符 — 原文件在会话工作目录中的相对路径。
- `textRelPath` (string)，最小 1 个字符 — 由该文件转换得到的 UTF-8 文本在会话工作目录中的相对路径；文件本身已是 UTF-8 文本时省略。
- `mime` (string)，最小 1 个字符 — 文件的媒体类型。
- `mtimeMs` (integer)，必填，format int64，最小 0 — 文件的上传时间，为 Unix 时间戳，单位为毫秒。

## 端点

### 列出参考资料

`GET /v1/projects/{projectId}/optimization/skill-generator/attachments`

列出指定生成会话已上传的参考资料，返回文件名、大小和工作区内的路径。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `200` — 附件列表
  返回一个对象：`items` (array of [Attachment](#attachment参考资料对象))。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-generator/attachments?threadId=skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "name": "订单路由规则.md",
      "size": 1840,
      "relPath": "attachments/订单路由规则.md",
      "textRelPath": "attachments/订单路由规则.txt",
      "mime": "text/markdown",
      "mtimeMs": 1765435200000
    }
  ]
}
```

### 上传参考资料

`POST /v1/projects/{projectId}/optimization/skill-generator/attachments`

为一个生成会话批量上传参考资料。服务端逐个处理并返回每个文件的接收结果，单个文件失败不影响其他文件。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：

#### 返回

- `200` — 上传完成，可能部分文件失败
  返回一个对象：`items` (array of [Attachment](#attachment参考资料对象))，`accepted` (array of object)，`errors` (array of object)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-generator/attachments"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "name": "订单路由规则.md",
      "size": 1840,
      "relPath": "attachments/订单路由规则.md",
      "textRelPath": "attachments/订单路由规则.txt",
      "mime": "text/markdown",
      "mtimeMs": 1765435200000
    }
  ],
  "accepted": [
    {
      "name": "订单路由规则.md",
      "bytes": 1840,
      "textName": "订单路由规则.txt"
    }
  ],
  "errors": []
}
```

### 删除参考资料

`DELETE /v1/projects/{projectId}/optimization/skill-generator/attachments`

删除一个参考资料及其衍生的 UTF-8 文本文件，返回删除后的附件列表。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `name` (string)，查询，必填，最小 1 个字符 — 参考资料的文件名，取值为附件列表中的 `name`。

#### 返回

- `200` — 删除后附件列表
  返回一个对象：`ok` (enum)，`items` (array of [Attachment](#attachment参考资料对象))。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/optimization/skill-generator/attachments?threadId=skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&name=%E8%AE%A2%E5%8D%95%E8%B7%AF%E7%94%B1%E8%A7%84%E5%88%99.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "ok": true,
  "items": []
}
```
