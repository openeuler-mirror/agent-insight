# 身份与访问 API

内容整理自 `apps/server/rest-interfaces/project-auth/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

身份与访问 API 负责平台的登录、会话和本地账号管理，并提供项目身份与权限查询。部署可选择本地账号、组织登录或 IDaaS（OpenID Connect）登录中的一种，登录成功后通过 Cookie 建立平台会话；独立登录模式下，平台管理员维护本地账号，用户可以修改自己的密码。项目身份与访问接口供凭据持有者查询当前身份、检查项目权限和列出项目成员。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。身份与访问 API 的模块约定如下：

- **基础路径**：登录、会话和密码端点位于 `/v1/auth/...`，账号管理端点位于 `/v1/access/admin/...`，都不带 `/v1/projects/{projectId}` 前缀，也不区分项目；只有项目身份与访问端点位于 `/v1/projects/{projectId}/access/...`。
- **会话 Cookie**：登录成功后通过 `Set-Cookie` 签发 `ai_account_session`（`Path=/`，`HttpOnly`，`SameSite=Strict`，HTTPS 下附加 `Secure`），之后的请求携带该 Cookie。账号须先设置密码时，改为签发只允许访问 `/v1/auth/password` 的 `ai_password_setup`。浏览器跳转类端点通过 `302` 或 `303` 响应的 `Location` 响应头跳转。
- **同源要求**：登录、修改密码和账号管理等写操作须从平台同源发起，`Origin` 请求头与部署配置的公开地址一致；跨源请求返回 403。
- **管理员接口**：`/v1/access/admin/...` 下的端点须由平台管理员账号的会话调用，非管理员返回 403。
- **密码规则**：新密码长度为 8 到 128 个字符，不可与账号的用户名相同。密码只出现在请求体中，响应不返回密码。
- **启用条件**：本地账号、会话、密码设置和账号管理须设置 `PLATFORM_LOCAL_ACCOUNT=1` 启用；组织登录和 IDaaS 登录分别通过 `PLATFORM_EXTERNAL_LOGIN_MODE=organization` 和 `PLATFORM_EXTERNAL_LOGIN_MODE=idaas_oauth` 启用。当前部署启用的登录方式以“查询登录方式”的返回为准。
- **登录限流**：本地账号登录在短时间内失败次数达到上限后返回 `429`，响应头 `Retry-After` 给出再次尝试前须等待的秒数。
- **缓存控制**：本模块的成功响应和错误响应都带 `Cache-Control: no-store`，浏览器和中间缓存不得缓存。

## 资源

| 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- |
| [登录方式与会话](session.md) | `auth` | 查询部署启用的登录方式，查询或延长账号会话的有效期 | [LoginMode](session.md#loginmode登录方式对象)、[SessionLifetime](session.md#sessionlifetime会话有效期对象) |
| [账号登录](login.md) | `auth` | 本地账号登录、组织登录和 IDaaS 登录，建立平台会话 | [LocalAccountCredentials](login.md#localaccountcredentials本地账号凭据对象)、[LocalLoginResult](login.md#localloginresult本地登录结果对象)、[LoginResult](login.md#loginresult登录结果对象) |
| [本地账号管理](accounts.md) | `access/admin/accounts` | 平台管理员列出、创建、批量创建和停用本地账号，重置账号密码 | [Account](accounts.md#account账号对象)、[AccountList](accounts.md#accountlist账号列表对象)、[AccountCreation](accounts.md#accountcreation账号创建请求对象)、[CreatedAccount](accounts.md#createdaccount账号创建结果对象)、[AccountBatchCreation](accounts.md#accountbatchcreation批量创建请求对象)、[AccountBatchResult](accounts.md#accountbatchresult批量创建结果对象) |
| [密码设置](password.md) | `auth/password` | 当前账号修改密码或完成首次密码设置 | [PasswordChange](password.md#passwordchange密码修改请求对象) |
| [项目身份与访问](access.md) | `projects/{projectId}/access` | 查询凭据对应的项目身份，检查项目权限，列出项目成员 | [AccessCheck](access.md#accesscheck权限检查请求对象)、[Grant](access.md#grant权限检查结果对象)、[Members](access.md#members成员列表对象)、[Member](access.md#member成员对象) |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `GET` | `auth/login-mode` | [查询登录方式](session.md#查询登录方式) | [登录方式与会话](session.md) |
| `GET` | `auth/session` | [查询会话剩余时间](session.md#查询会话剩余时间) | [登录方式与会话](session.md) |
| `POST` | `auth/session` | [延长会话有效期](session.md#延长会话有效期) | [登录方式与会话](session.md) |
| `POST` | `auth/apikey` | [本地账号登录](login.md#本地账号登录) | [账号登录](login.md) |
| `GET` | `auth/organization` | [组织登录](login.md#组织登录) | [账号登录](login.md) |
| `GET` | `auth/idaas-oauth/authorize` | [跳转 IDaaS 授权页](login.md#跳转-idaas-授权页) | [账号登录](login.md) |
| `GET` | `auth/idaas-oauth/callback` | [IDaaS 授权回调](login.md#idaas-授权回调) | [账号登录](login.md) |
| `POST` | `auth/idaas-oauth/complete` | [完成 IDaaS 登录](login.md#完成-idaas-登录) | [账号登录](login.md) |
| `GET` | `access/admin/accounts` | [列出本地账号](accounts.md#列出本地账号) | [本地账号管理](accounts.md) |
| `POST` | `access/admin/accounts` | [创建本地账号](accounts.md#创建本地账号) | [本地账号管理](accounts.md) |
| `DELETE` | `access/admin/accounts/{username}` | [停用本地账号](accounts.md#停用本地账号) | [本地账号管理](accounts.md) |
| `POST` | `access/admin/accounts/{username}/reset-password` | [重置账号密码](accounts.md#重置账号密码) | [本地账号管理](accounts.md) |
| `POST` | `access/admin/accounts/batch` | [批量创建本地账号](accounts.md#批量创建本地账号) | [本地账号管理](accounts.md) |
| `GET` | `auth/password` | [查询改密模式](password.md#查询改密模式) | [密码设置](password.md) |
| `POST` | `auth/password` | [修改或设置密码](password.md#修改或设置密码) | [密码设置](password.md) |
| `GET` | `projects/{projectId}/access/identity` | [查询项目身份](access.md#查询项目身份) | [项目身份与访问](access.md) |
| `POST` | `projects/{projectId}/access/access-checks` | [检查项目权限](access.md#检查项目权限) | [项目身份与访问](access.md) |
| `GET` | `projects/{projectId}/access/members` | [列出项目成员](access.md#列出项目成员) | [项目身份与访问](access.md) |

## 参考

- [身份与访问 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
