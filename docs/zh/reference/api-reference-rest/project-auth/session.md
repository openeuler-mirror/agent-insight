# 登录方式与会话

登录前先查询部署启用的登录方式；登录后通过会话接口查询剩余有效时间，并在用户操作时延长会话。项目令牌模式下没有账号会话，会话接口返回 204。

## LoginMode（登录方式对象）

```json
{
  "mode": "standalone"
}
```

### 属性

- `mode` (enum)，必填，取值 `"project"`、`"standalone"`、`"organization"`、`"idaas_oauth"` — 部署启用的登录方式：`project` 为项目令牌，`standalone` 为本地账号，`organization` 为组织登录，`idaas_oauth` 为 IDaaS（OpenID Connect）。

## SessionLifetime（会话有效期对象）

```json
{
  "remainingMs": 3600000,
  "idleSeconds": 28800
}
```

### 属性

- `remainingMs` (integer)，必填，format int64，最小 0 — 会话的剩余有效时间，单位为毫秒。
- `idleSeconds` (integer)，必填，最小 1 — 会话的空闲时限，单位为秒；连续无用户操作达到该时长后会话到期。

## 端点

### 查询登录方式

`GET /v1/auth/login-mode`

返回当前部署启用的登录方式，不要求已登录。

#### 返回

- `200` — 部署启用的登录模式
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  返回一个 [LoginMode](#loginmode登录方式对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/auth/login-mode"
```

响应：

```json
{
  "mode": "standalone"
}
```

### 查询会话剩余时间

`GET /v1/auth/session`

返回服务端计算的当前账号会话剩余时间和空闲时限，不延长会话。项目令牌模式下不适用，返回 204。

#### 返回

- `200` — 服务端计算的会话剩余时间及空闲时限
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  返回一个 [SessionLifetime](#sessionlifetime会话有效期对象) 对象。
- `204` — 项目令牌模式不适用账号续期
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。

#### 示例

```sh
curl "https://<平台地址>/v1/auth/session"
```

响应：

```json
{
  "remainingMs": 3600000,
  "idleSeconds": 28800
}
```

### 延长会话有效期

`POST /v1/auth/session`

由同源页面上的用户操作触发，延长当前账号会话的有效期，并返回延长后的剩余时间和空闲时限；延长后的有效期不超过登录时确定的最长期限。项目令牌模式下不适用，返回 204。

#### 返回

- `200` — 服务端计算的会话剩余时间及空闲时限
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。
  返回一个 [SessionLifetime](#sessionlifetime会话有效期对象) 对象。
- `204` — 项目令牌模式不适用账号续期
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 标准错误响应，定位编号用于服务端日志。
    - 响应头 `Cache-Control` (enum)，取值 `"no-store"` — 禁止缓存认证响应。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/auth/session"
```

响应：

```json
{
  "remainingMs": 3600000,
  "idleSeconds": 28800
}
```
