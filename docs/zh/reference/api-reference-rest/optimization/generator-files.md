# 工作区文件

工作区是生成会话中存放生成文件的虚拟目录，以 `/workspace` 为根。接口按目录列出文件、读取文件元信息和内容、保存文本修改并下载文件；保存以最后读取到的修改时间为条件，文件已被其他修改更新时返回 409。

## FileInfo（文件信息对象）

```json
{
  "path": "/workspace/SKILL.md",
  "name": "SKILL.md",
  "isDirectory": false,
  "size": 170,
  "mimeType": "text/markdown",
  "modified_at": "2026-05-12T09:00:00.000Z",
  "created_at": "2026-05-12T08:30:00.000Z"
}
```

### 属性

- `path` (string)，必填，最小 10 个字符 — 会话内规范虚拟路径，以 /workspace 为根。服务端须确认目标属于该会话的生成工作目录。
- `name` (string)，必填，最小 1 个字符 — 文件名或目录名。
- `isDirectory` (boolean)，必填 — 是否为目录。
- `size` (integer)，必填，最小 0 — 文件的字节大小；目录为 0。
- `mimeType` (string)，必填，最小 1 个字符 — 文件的媒体类型。
- `modified_at` (string)，必填，format date-time — 最近一次修改的时间。
- `created_at` (string)，必填，format date-time — 创建的时间。

## 端点

### 列出目录内容

`GET /v1/projects/{projectId}/optimization/skill-generator/files/list`

列出会话工作目录中指定目录的直接子项，包括文件和子目录；省略 `path` 时列出根目录。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `path` (string)，查询，最小 10 个字符，默认 `"/workspace"` — 要列出的目录路径，以 `/workspace` 为根；省略时列出根目录。

#### 返回

- `200` — 指定目录中的直接子项
  返回一个对象：`path` (string)，`items` (array of object)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-generator/files/list?threadId=skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&path=%2Fworkspace"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "path": "/workspace",
  "items": [
    {
      "name": "SKILL.md",
      "path": "/workspace/SKILL.md",
      "type": "file",
      "size": 170,
      "modified_at": "2026-05-12T09:00:00.000Z"
    },
    {
      "name": "references",
      "path": "/workspace/references",
      "type": "dir",
      "size": 0,
      "modified_at": "2026-05-12T08:30:00.000Z"
    }
  ]
}
```

### 读取文件信息

`GET /v1/projects/{projectId}/optimization/skill-generator/files/info`

读取工作区中指定文件或目录的元信息，包括路径、类型、大小和修改时间。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `path` (string)，查询，必填，最小 10 个字符 — 目标文件的路径，以 `/workspace` 为根。

#### 返回

- `200` — 文件路径、类型、大小与修改时间
  返回一个 [FileInfo](#fileinfo文件信息对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-generator/files/info?threadId=skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&path=%2Fworkspace%2FSKILL.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "path": "/workspace/SKILL.md",
  "name": "SKILL.md",
  "isDirectory": false,
  "size": 170,
  "mimeType": "text/markdown",
  "modified_at": "2026-05-12T09:00:00.000Z",
  "created_at": "2026-05-12T08:30:00.000Z"
}
```

### 读取文件内容

`GET /v1/projects/{projectId}/optimization/skill-generator/files/content`

读取工作区中指定文件的内容。文本文件以 UTF-8 返回，其他文件以 Base64 返回。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `path` (string)，查询，必填，最小 10 个字符 — 目标文件的路径，以 `/workspace` 为根。

#### 返回

- `200` — 文本使用 UTF-8，二进制使用 Base64
  返回一个 `FileContent` 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-generator/files/content?threadId=skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&path=%2Fworkspace%2FSKILL.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "path": "/workspace/SKILL.md",
  "name": "SKILL.md",
  "isDirectory": false,
  "size": 170,
  "mimeType": "text/markdown",
  "modified_at": "2026-05-12T09:00:00.000Z",
  "created_at": "2026-05-12T08:30:00.000Z",
  "isText": true,
  "encoding": "utf8",
  "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。"
}
```

### 保存文件内容

`PUT /v1/projects/{projectId}/optimization/skill-generator/files/content`

保存工作区中指定文本文件的内容。请求须携带最后一次读取到的修改时间 `previousModifiedAt`；文件在此期间已被修改时返回 409，应重新读取后再保存。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `threadId` (string)，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
  - `path` (string)，必填，最小 10 个字符 — 会话内规范虚拟路径，以 /workspace 为根。服务端须确认目标属于该会话的生成工作目录。
  - `content` (string)，必填 — 要保存的文件全文。
  - `previousModifiedAt` (string)，必填，format date-time — 最后一次读取该文件时返回的 `modified_at`，用于检测文件是否已被其他操作修改。

#### 返回

- `200` — 文件已保存并返回新的修改时间
  返回一个 `FileSaveResult` 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 工作区文件已变化，客户端应保留旧草稿并提示重新读取。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/optimization/skill-generator/files/content"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "threadId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "path": "/workspace/SKILL.md",
    "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
    "previousModifiedAt": "2026-05-12T09:00:00.000Z"
  }'
```

响应：

```json
{
  "path": "/workspace/SKILL.md",
  "saved": true,
  "size": 170,
  "modified_at": "2026-05-12T09:10:00.000Z"
}
```

### 下载文件

`GET /v1/projects/{projectId}/optimization/skill-generator/files/download`

下载工作区中的指定文件，响应体为文件的原始字节。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `threadId` (string)，查询，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。
- `path` (string)，查询，必填，最小 10 个字符 — 目标文件的路径，以 `/workspace` 为根。

#### 返回

- `200` — 授权会话内所选文件的原始字节。
  - `Content-Type: application/octet-stream`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。
