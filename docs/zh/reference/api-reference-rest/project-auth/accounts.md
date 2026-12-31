# 本地账号管理

独立登录模式下由平台管理员维护本地账号。新建的账号处于待激活状态，首次登录须设置密码；停用账号保留用户名和历史业务归属，并撤销登录凭据。新密码须满足 [NewPassword（新密码）](common.md#newpassword新密码) 的要求。

## Account（账号对象）

```json
{
  "username": "app-tester",
  "isAdmin": false,
  "hasPassword": true,
  "disabled": false,
  "createdAt": "2026-12-01T08:00:00.000Z",
  "passwordUpdatedAt": "2026-12-02T09:30:00.000Z"
}
```

### 属性

- `username` (string)，必填 — 本地账号的用户名。
- `isAdmin` (boolean)，必填 — 是否为平台管理员。管理员可管理本地账号，并对项目拥有 `project:manage` 和 `members:list` 权限。
- `hasPassword` (boolean)，必填 — 账号是否已设置密码。
- `disabled` (boolean)，必填 — 账号是否已停用。停用后保留用户名和历史业务归属，登录凭据已撤销。
- `createdAt` (string)，必填，format date-time，可为 null — 账号的创建时间。
- `passwordUpdatedAt` (string)，必填，format date-time，可为 null — 密码最近一次更新的时间；账号等待首次设置密码时为 `null`。

## AccountList（账号列表对象）

```json
{
  "accounts": [
    {
      "username": "admin",
      "isAdmin": true,
      "hasPassword": true,
      "disabled": false,
      "createdAt": "2026-11-20T08:00:00.000Z",
      "passwordUpdatedAt": "2026-11-20T08:00:00.000Z"
    },
    {
      "username": "app-tester",
      "isAdmin": false,
      "hasPassword": true,
      "disabled": false,
      "createdAt": "2026-12-01T08:00:00.000Z",
      "passwordUpdatedAt": "2026-12-02T09:30:00.000Z"
    },
    {
      "username": "former-user",
      "isAdmin": false,
      "hasPassword": true,
      "disabled": true,
      "createdAt": "2026-12-03T08:00:00.000Z",
      "passwordUpdatedAt": "2026-12-03T08:00:00.000Z"
    }
  ],
  "currentUsername": "admin"
}
```

### 属性

- `accounts` (array of [Account](#account账号对象))，必填 — 本地账号列表，按用户名排序。
- `currentUsername` (string)，必填 — 发起请求的平台管理员账号的用户名。

## AccountCreation（账号创建请求对象）

```json
{
  "username": "data-viewer"
}
```

### 属性

- `username` (string)，必填，范围 1 到 128 个字符 — 独立登录账号。服务端去空白、转小写并校验账号或邮箱格式。
- `password` ([NewPassword](common.md#newpassword新密码))
- `acknowledgeAdmin` (boolean)，默认 `false` — 确认部署配置列为管理员的账号。未经确认，单个创建返回 409，批量创建跳过对应账号。

## CreatedAccount（账号创建结果对象）

```json
{
  "username": "data-viewer",
  "adminGranted": false,
  "initialPassword": "Activate-7f3k9x2m"
}
```

### 属性

- `username` (string)，必填，范围 1 到 128 个字符 — 独立登录账号。服务端去空白、转小写并校验账号或邮箱格式。
- `adminGranted` (boolean)，必填 — 是否已授予平台管理员权限。
- `initialPassword` (string)，必填，最小 1 个字符 — 一次性激活密码，仅创建响应返回。账号首次登录必须修改密码。

## AccountBatchCreation（批量创建请求对象）

```json
{
  "usernames": [
    "data-viewer",
    "app-tester",
    "ops admin"
  ]
}
```

### 属性

- `usernames` (array of string)，必填，范围 1 到 200 项 — 待创建账号的用户名列表，元素不可重复。服务端逐个去除首尾空白、转为小写并校验格式。
- `acknowledgeAdmin` (boolean)，默认 `false` — 确认部署配置列为管理员的账号。未经确认，单个创建返回 409，批量创建跳过对应账号。

## AccountBatchResult（批量创建结果对象）

```json
{
  "created": [
    {
      "username": "data-viewer",
      "initialPassword": "Activate-7f3k9x2m"
    }
  ],
  "skipped": [
    {
      "username": "app-tester",
      "reason": "exists"
    },
    {
      "username": "ops admin",
      "reason": "invalid"
    }
  ]
}
```

### 属性

- `created` (array of object)，必填 — 创建成功的账号及其一次性激活密码。
  - 每一项：
    - `username` (string)，必填，范围 1 到 128 个字符 — 独立登录账号。服务端去空白、转小写并校验账号或邮箱格式。
    - `initialPassword` (string)，必填，最小 1 个字符 — 一次性激活密码，仅创建响应返回。账号首次登录必须修改密码。
- `skipped` (array of object)，必填 — 未创建的账号及跳过原因。
  - 每一项：
    - `username` (string)，必填 — 未创建的账号，保留提交时的原始写法。
    - `reason` (enum)，必填，取值 `"invalid"`、`"exists"`、`"admin_confirmation_required"` — 跳过原因：`invalid` 为用户名格式无效，`exists` 为账号已存在，`admin_confirmation_required` 为账号属于部署配置的管理员且未经确认。

## 端点

### 列出本地账号

`GET /v1/access/admin/accounts`

独立登录模式的平台管理员查看本地账号及状态。返回结果须禁止缓存。

#### 返回

- `200` — 账号摘要和当前管理员账号
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个 [AccountList](#accountlist账号列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/access/admin/accounts"
  -b "ai_account_session=<账号会话值>"
```

响应：

```json
{
  "accounts": [
    {
      "username": "admin",
      "isAdmin": true,
      "hasPassword": true,
      "disabled": false,
      "createdAt": "2026-11-20T08:00:00.000Z",
      "passwordUpdatedAt": "2026-11-20T08:00:00.000Z"
    },
    {
      "username": "app-tester",
      "isAdmin": false,
      "hasPassword": true,
      "disabled": false,
      "createdAt": "2026-12-01T08:00:00.000Z",
      "passwordUpdatedAt": "2026-12-02T09:30:00.000Z"
    },
    {
      "username": "former-user",
      "isAdmin": false,
      "hasPassword": true,
      "disabled": true,
      "createdAt": "2026-12-03T08:00:00.000Z",
      "passwordUpdatedAt": "2026-12-03T08:00:00.000Z"
    }
  ],
  "currentUsername": "admin"
}
```

### 创建本地账号

`POST /v1/access/admin/accounts`

可选初始密码。省略时生成一次性激活密码。账号已存在时返回 409，部署管理员账号未经确认时返回 ADMIN_CONFIRMATION_REQUIRED。

#### 参数

- 请求体（JSON，必填）：[AccountCreation](#accountcreation账号创建请求对象)，属性见上文。

#### 返回

- `201` — 新建账号及一次性激活密码
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个 [CreatedAccount](#createdaccount账号创建结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 分类错误及日志定位编号。改密错误可用 CURRENT_PASSWORD_INVALID 定位当前密码验证失败。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"`

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/access/admin/accounts"
  -b "ai_account_session=<账号会话值>"
  -H "Content-Type: application/json"
  -d '{
    "username": "data-viewer"
  }'
```

响应：

```json
{
  "username": "data-viewer",
  "adminGranted": false,
  "initialPassword": "Activate-7f3k9x2m"
}
```

### 停用本地账号

`DELETE /v1/access/admin/accounts/{username}`

平台管理员停用其他账号并撤销登录凭据，保留用户名与历史业务归属。禁止停用自身。

#### 参数

- `username` (string)，路径，必填，最小 1 个字符 — 本地账号的用户名。

#### 返回

- `204` — 操作成功，响应不含密码或凭据。
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 重置账号密码

`POST /v1/access/admin/accounts/{username}/reset-password`

平台管理员设置临时密码。旧凭据失效，账号下次登录后需修改密码。已停用账号不可重置。

#### 参数

- `username` (string)，路径，必填，最小 1 个字符 — 本地账号的用户名。
- 请求体（JSON，必填）：
  - `password` ([NewPassword](common.md#newpassword新密码))，必填

#### 返回

- `204` — 操作成功，响应不含密码或凭据。
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/access/admin/accounts/app-tester/reset-password"
  -b "ai_account_session=<账号会话值>"
  -H "Content-Type: application/json"
  -d '{
    "password": "Temp-Passw0rd-9q"
  }'
```

### 批量创建本地账号

`POST /v1/access/admin/accounts/batch`

逐账号验证并创建。记录已存在、格式错误或需管理员确认的账号。返回新建账号的一次性激活密码。

#### 参数

- 请求体（JSON，必填）：[AccountBatchCreation](#accountbatchcreation批量创建请求对象)，属性见上文。

#### 返回

- `200` — 逐账号创建与跳过结果
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个 [AccountBatchResult](#accountbatchresult批量创建结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/access/admin/accounts/batch"
  -b "ai_account_session=<账号会话值>"
  -H "Content-Type: application/json"
  -d '{
    "usernames": [
      "data-viewer",
      "app-tester",
      "ops admin"
    ]
  }'
```

响应：

```json
{
  "created": [
    {
      "username": "data-viewer",
      "initialPassword": "Activate-7f3k9x2m"
    }
  ],
  "skipped": [
    {
      "username": "app-tester",
      "reason": "exists"
    },
    {
      "username": "ops admin",
      "reason": "invalid"
    }
  ]
}
```
