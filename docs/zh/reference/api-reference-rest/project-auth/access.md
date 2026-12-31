# 项目身份与访问

凭项目令牌、项目会话 Cookie 或账号会话 Cookie，查询当前凭据对应的项目、工作区和调用身份。启用独立登录后，可按账号角色检查对项目的操作权限；项目管理员可分页列出项目启用的本地账号及其角色。

## AccessCheck（权限检查请求对象）

```json
{
  "action": "project:read",
  "resourceId": "default"
}
```

### 属性

- `action` (string)，必填，最小 1 个字符 — 待检查的操作，例如 `project:read`、`project:manage` 或 `members:list`。
- `resourceId` (string)，必填，最小 1 个字符 — 操作的对象，须为当前项目的编号。

## Grant（权限检查结果对象）

```json
{
  "allowed": true
}
```

### 属性

- `allowed` (boolean)，必填 — 当前身份是否被允许对该资源执行该操作。

## Members（成员列表对象）

```json
{
  "items": [
    {
      "principalId": "account:admin",
      "role": "admin"
    },
    {
      "principalId": "account:app-tester",
      "role": "member"
    }
  ]
}
```

### 属性

- `items` (array of [Member](#member成员对象))，必填 — 当前页的成员，按用户名排序。
- `nextCursor` (string)，最小 1 个字符 — 下一页的游标；没有下一页时省略。

## Member（成员对象）

```json
{
  "principalId": "account:app-tester",
  "role": "member"
}
```

### 属性

- `principalId` (string)，必填，最小 1 个字符 — 成员的身份标识，本地账号为 `account:<用户名>`。
- `role` (string)，必填，最小 1 个字符 — 成员在项目中的角色：`admin` 为项目管理员，`member` 为普通成员。

## 端点

### 查询项目身份

`GET /v1/projects/{projectId}/access/identity`

返回当前凭据对应的项目编号、工作区编号和调用身份标识。凭据可以是项目令牌、项目会话 Cookie 或账号会话 Cookie，三者任选其一。

#### 参数

- `projectId` (string)，路径，必填 — 项目编号。

#### 返回

- `200` — 凭据对应的项目、工作区与调用身份
  返回一个对象，字段如下：
    - `projectId` (string)，必填 — 凭据对应的项目编号。
    - `workspaceId` (string)，必填 — 凭据对应的工作区编号；当前与项目编号相同。
    - `principalId` (string)，必填 — 调用身份的标识，由认证方式决定：项目令牌为 `observation-api`，本地账号为 `account:<用户名>`，组织登录或 IDaaS 登录为 `external:` 前缀的标识。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 凭据缺失或无效
  - `403` — 项目未授权或会话来源不允许

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/access/identity"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "projectId": "default",
  "workspaceId": "default",
  "principalId": "observation-api"
}
```

### 检查项目权限

`POST /v1/projects/{projectId}/access/access-checks`

启用独立登录后，读取当前项目的账号角色。resourceId 须为本项目 ID。项目成员允许 project:read，管理员另可使用 project:manage 和 members:list。实际写操作仍须服务端授权。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[AccessCheck](#accesscheck权限检查请求对象)，属性见上文。

#### 返回

- `200` — 成功
  返回一个 [Grant](#grant权限检查结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/access/access-checks"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "action": "project:read",
    "resourceId": "default"
  }'
```

响应：

```json
{
  "allowed": true
}
```

### 列出项目成员

`GET /v1/projects/{projectId}/access/members`

启用独立登录后，项目管理员可读取该项目启用的本地账号。结果按账号排序，响应提供下一页游标。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `cursor` (string)，查询，最小 1 个字符 — 上一页响应返回的 `nextCursor`，用于读取下一页。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 每页返回的成员数量。

#### 返回

- `200` — 成功
  返回一个 [Members](#members成员列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/access/members?limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "principalId": "account:admin",
      "role": "admin"
    },
    {
      "principalId": "account:app-tester",
      "role": "member"
    }
  ]
}
```
