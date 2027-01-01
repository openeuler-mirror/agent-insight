# 密码设置

使用当前会话修改自己的密码，账号身份取自会话。账号须先设置密码时，登录签发的是只能用于设置密码的短时会话，此时只提交新密码；使用账号会话修改密码时须验证当前密码。新密码须满足 [NewPassword（新密码）](common.md#newpassword新密码) 的要求。

## PasswordChange（密码修改请求对象）

```json
{
  "currentPassword": "Example-Passw0rd",
  "newPassword": "Renewed-Passw0rd"
}
```

### 属性

- `currentPassword` (string)，format password — 当前的密码。使用账号会话时必填；使用首次设置会话时省略。
- `newPassword` ([NewPassword](common.md#newpassword新密码))，必填

## 端点

### 查询改密模式

`GET /v1/auth/password`

根据当前已认证会话返回改密或首次设置模式。账号身份取自会话。首次设置会话仅能用于改密。

#### 返回

- `200` — 该会话允许的操作模式
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个对象，字段如下：
    - `mode` (enum)，必填，取值 `"change"`、`"setup"` — 当前会话允许的密码操作模式：`change` 为修改密码，须提供当前密码；`setup` 为首次设置密码，只提交新密码。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/auth/password"
  -b "ai_account_session=<账号会话值>"
```

响应：

```json
{
  "mode": "change"
}
```

### 修改或设置密码

`POST /v1/auth/password`

使用账号会话时须验证当前密码。使用有效的一次性首次设置会话时只提交新密码。成功时更新会话 Cookie 并使首次设置会话失效，响应体为空。

#### 参数

- 请求体（JSON，必填）：[PasswordChange](#passwordchange密码修改请求对象)，属性见上文。

#### 返回

- `204` — 操作成功，响应不含密码或凭据。
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/auth/password"
  -b "ai_account_session=<账号会话值>"
  -H "Content-Type: application/json"
  -d '{
    "currentPassword": "Example-Passw0rd",
    "newPassword": "Renewed-Passw0rd"
  }'
```
