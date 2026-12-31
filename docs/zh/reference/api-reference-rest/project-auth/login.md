# 账号登录

三种登录方式都通过 `Set-Cookie` 签发 `ai_account_session` 建立平台会话，响应体只返回登录状态。组织登录和 IDaaS 登录面向浏览器：服务端重定向到外部身份提供方，完成认证后经回调回到本站，再由完成接口建立会话。

## LocalAccountCredentials（本地账号凭据对象）

```json
{
  "username": "app-tester",
  "password": "Example-Passw0rd"
}
```

### 属性

- `username` (string)，必填，范围 1 到 128 个字符 — 本地账号的用户名，服务端去除首尾空白并转为小写后匹配。
- `password` (string)，必填，format password，范围 1 到 128 个字符 — 本地账号的密码；账号待激活时为创建时返回的初始密码。

## LocalLoginResult（本地登录结果对象）

```json
{
  "state": "authenticated"
}
```

### 属性

- `state` (enum)，必填，取值 `"authenticated"`、`"password_setup"` — 登录状态：`authenticated` 表示已建立平台会话；`password_setup` 表示账号须先设置密码，此时签发的会话只能用于设置密码。

## LoginResult（登录结果对象）

```json
{
  "state": "authenticated"
}
```

### 属性

- `state` (enum)，必填，取值 `"authenticated"` — 登录状态，固定为 `authenticated`，表示已建立平台会话。

## 端点

### 本地账号登录

`POST /v1/auth/apikey`

通过 PLATFORM_LOCAL_ACCOUNT=1 启用独立账号登录。PLATFORM_PUBLIC_URL 留空时按 HTTP 直连 IP 或 localhost 与端口校验来源。显式配置后严格匹配指定的 HTTP 或 HTTPS 源。对登录失败做限流并使用统一凭据错误。响应体只返回登录状态。

#### 参数

- 请求体（JSON，必填）：[LocalAccountCredentials](#localaccountcredentials本地账号凭据对象)，属性见上文。

#### 返回

- `200` — 已建立账号会话，或需要先修改初始密码
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Set-Cookie` (string) — 成功时签发 ai_account_session，路径为 /。需首次设置时签发 ai_password_setup，路径为 /v1/auth/password，只允许改密。两种 Cookie 都使用 HttpOnly、SameSite=Strict，HTTPS 下还使用 Secure。
  返回一个 [LocalLoginResult](#localloginresult本地登录结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - `429` — 尝试过多
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
    - 响应头 `Retry-After` (integer)，最小 1 — 再尝试前等待的秒数

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/auth/apikey"
  -H "Content-Type: application/json"
  -d '{
    "username": "app-tester",
    "password": "Example-Passw0rd"
  }'
```

响应：

```json
{
  "state": "authenticated"
}
```

### 组织登录

`GET /v1/auth/organization`

使用 PLATFORM_EXTERNAL_LOGIN_MODE=organization。仅将部署指定的身份 Cookie 发送给可信的 HTTPS 用户信息接口，成功后建立平台会话。浏览器使用 continue=1 进行导航时，由服务端重定向到可信组织登录地址，或在已有有效组织身份时完成登录并跳转到 returnTo。

#### 参数

- `continue` (enum)，查询，取值 `"1"` — 使用 1 选择浏览器导航模式。缺失时返回 JSON。
- `returnTo` (string)，查询 — 认证后回到此站内路径。拒绝外链、协议相对链接、控制字符、认证与 API 路径。

#### 返回

- `200` — 已建立账号会话
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Set-Cookie` (string) — 成功时签发 ai_account_session。HTTPS Secure、HttpOnly、SameSite=Strict，路径为 /。
  返回一个 [LoginResult](#loginresult登录结果对象) 对象。
- `302` — 跳转到组织登录地址
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Location` (string) — 部署配置并校验的 HTTPS 组织登录地址。组织完成登录后回到本站登录页。
- `303` — 会话建立后返回站内页面
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Location` (string) — 经校验的站内 returnTo，默认 /trace。
  - 响应头 `Set-Cookie` (string) — 成功时签发 ai_account_session。HTTPS Secure、HttpOnly、SameSite=Strict，路径为 /。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - `403` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。

#### 示例

```sh
curl "https://<平台地址>/v1/auth/organization"
```

响应：

```json
{
  "state": "authenticated"
}
```

### 跳转 IDaaS 授权页

`GET /v1/auth/idaas-oauth/authorize`

使用 PLATFORM_EXTERNAL_LOGIN_MODE=idaas_oauth 接入 OpenID Connect。服务端生成有有效期的 state、nonce 和 PKCE S256 凭据，绑定浏览器及站内回跳地址。

#### 参数

- `returnTo` (string)，查询 — 认证后回到此站内路径。拒绝外链、协议相对链接、控制字符、认证与 API 路径。

#### 返回

- `302` — 浏览器访问 IDaaS HTTPS 授权地址
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Location` (string) — 部署配置的授权端点。
  - 响应头 `Set-Cookie` (string) — 临时 state Cookie。Secure、HttpOnly、SameSite=Lax，限回调路径。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### IDaaS 授权回调

`GET /v1/auth/idaas-oauth/callback`

核验有效期、Cookie 与 state 的绑定，防止重放。服务端交换授权码并校验签名、iss、aud、nonce 和已配置的用户组，清除 state Cookie。重定向 URL 和诊断日志不得保留授权码、Cookie 或第三方错误描述。

#### 参数

- `code` (string)，查询 — 授权成功时返回的一次性授权码。
- `state` (string)，查询 — 与授权请求绑定的 state。
- `error` (string)，查询 — 授权失败时返回的错误标识。

#### 返回

- `303` — 回到本站登录页完成身份确认
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Location` (string) — 成功时 /login?idaas=complete，回跳路径来自已验证的状态。失败时 /login?idaasError=原因码，可携带 errorId/requestId。仅传递安全原因码与定位编号，禁止转发第三方消息或凭据。
  - 响应头 `Set-Cookie` (string) — 成功时签发短时一次性 IDaaS 完成 Cookie。Secure、HttpOnly、SameSite=Lax，限完成路径。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 完成 IDaaS 登录

`POST /v1/auth/idaas-oauth/complete`

从受限 Cookie 读取并一次性消费授权结果。认证服务校验请求来自应用同源，响应不得携带 API Key、密码或会话令牌。无效或已使用的授权返回 401。

#### 返回

- `200` — 已签发平台会话并清除一次性 Cookie
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  - 响应头 `Set-Cookie` (string) — 成功时签发 ai_account_session。HTTPS Secure、HttpOnly、SameSite=Strict，路径为 /。
  返回一个 [LoginResult](#loginresult登录结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/auth/idaas-oauth/complete"
  -b "ai_idaas_completion=<IDaaS 完成会话值>"
```

响应：

```json
{
  "state": "authenticated"
}
```
