# Skill 版本同步

## 端点

### 读取客户端可用的 Skill 版本清单

`GET /v1/projects/{projectId}/observation/ingest/sync/manifest`

读取当前调用者可访问的已上传 Skill 及其已激活版本。客户端使用每项的 downloadUrl 下载固定版本的归档。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 读取客户端可用的 Skill 版本清单
  返回一个对象，字段如下：
    - `skills` (array of object)，必填 — 调用者可访问的 Skill 列表。
      - 每一项：
        - `id` (string)，必填，最小 1 个字符 — Skill 编号。
        - `name` (string)，必填，最小 1 个字符 — Skill 名称。
        - `version` (string)，必填 — 已激活的版本号。
        - `updatedAt` (string)，必填，format date-time — 版本更新时间。
        - `downloadUrl` (string)，必填 — 固定版本归档的下载地址。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/ingest/sync/manifest"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "skills": [
    {
      "id": "skill-1",
      "name": "order-routing",
      "version": "3",
      "updatedAt": "2026-05-12T09:00:00.000Z",
      "downloadUrl": "https://<平台地址>/v1/projects/default/skills/order-routing/versions/3/archive"
    }
  ]
}
```

### 同步 Skill 版本到 OpenCode 工作区

`POST /v1/projects/{projectId}/observation/ingest/sync/opencode`

服务端按部署配置决定工作区目录并校验 Skill 访问权限。

联调模式：OBSERVATION_SKILL_SYNC_MOCK=1 且开启优化工作区 Mock；将指定版本的归档复制到进程内模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `skillId` (string)，必填，最小 1 个字符 — Skill 编号。
  - `version` (string)，必填 — 要同步的版本号。

#### 返回

- `200` — 同步指定 Skill 版本到受管 OpenCode 工作区
  返回一个对象，字段如下：
    - `success` (boolean)，必填 — 是否同步成功。
    - `skillId` (string)，必填 — 已同步的 Skill 编号。
    - `version` (string)，必填 — 已同步的版本号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/ingest/sync/opencode"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "skillId": "skill-1",
    "version": "3"
  }'
```

响应：

```json
{
  "success": true,
  "skillId": "skill-1",
  "version": "3"
}
```
