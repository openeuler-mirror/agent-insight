# Interface: NativeExternalIdentityService

通过部署的外部身份提供方让用户登录，并保存其会话。

## Remarks

权限范围：会话属于部署所属的项目；`targetProject` 必须指向该项目。
跨请求状态：会话在配置的空闲时间或绝对生命周期到期后失效；登录 `state` 有效期为 300 秒，`completion` 为 60 秒，且都只能使用一次。
调用方：`apps/server/src/controllers/project-auth/accounts.ts`、`apps/server/src/bootstrap/http.ts`。

## Extends

- [`AccountSessionLifetime`](../../account-session-service/interfaces/AccountSessionLifetime.md)

## Properties

### mode

```ts
readonly mode: ExternalLoginMode;
```

部署的登录模式。

### organizationCookie?

```ts
readonly organizationCookie?: string;
```

携带组织身份的 Cookie 名称；只在 organization 模式下出现。

### origin

```ts
readonly origin: string;
```

身份提供方回跳用的平台 HTTPS 源。

### sessionPolicy

```ts
readonly sessionPolicy: AccountSessionPolicy;
```

当前生效的会话限制。

#### Inherited from

[`AccountSessionLifetime`](../../account-session-service/interfaces/AccountSessionLifetime.md).[`sessionPolicy`](../../account-session-service/interfaces/AccountSessionLifetime.md#sessionpolicy)

## Methods

### authenticate()

```ts
authenticate(session, targetProject): Promise<ProjectIdentity>;
```

返回外部会话所属账号的身份。

#### Parameters

##### session

`string`

外部会话令牌。

##### targetProject

`string`

请求所针对的项目；必须是部署所属的项目。

#### Returns

`Promise`\<[`ProjectIdentity`](../../access-service/type-aliases/ProjectIdentity.md)\>

该账号的身份。

#### Throws

AUTH_REQUIRED - 会话令牌格式不合法或未知。

PROJECT_FORBIDDEN - `targetProject` 与部署所属的项目不一致。

### beginIdaas()

```ts
beginIdaas(returnTo?): Promise<{
  binding: string;
  url: string;
}>;
```

开始一次 OAuth 授权码流程。

#### Parameters

##### returnTo?

`string`

登录完成后要返回的路径；不安全的路径会被替换。

#### Returns

`Promise`\<\{
  `binding`: `string`;
  `url`: `string`;
\}\>

回调时必须出示的 `binding`，以及授权端点的 `url`。

#### Throws

AUTH_REQUIRED - 部署不处于 `idaas_oauth` 模式。

#### Remarks

REST 对应接口：`GET /v1/auth/idaas-oauth/authorize`。

#### Example

```ts
import type { NativeExternalIdentityService } from './external-login-service';

declare const identity: NativeExternalIdentityService;

const { binding, url } = await identity.beginIdaas('/trace');
console.log(binding.length > 0, url.startsWith('https://'));
```

### callbackIdaas()

```ts
callbackIdaas(input): Promise<{
  completion: string;
  returnTo: string;
}>;
```

在身份提供方的回调中结束 OAuth 授权码流程。

#### Parameters

##### input

本次流程的 `state` 和 `binding`、授权 `code`，以及用户是否拒绝了授权（`denied`）。

###### binding?

`string`

###### code?

`string`

###### denied

`boolean`

###### state?

`string`

#### Returns

`Promise`\<\{
  `completion`: `string`;
  `returnTo`: `string`;
\}\>

用于换取会话的一次性 `completion`，以及登录完成后要返回的路径。

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 本次流程未知、已过期、属于其他模式，或绑定信息不匹配。

AUTHORIZATION_DENIED - 用户拒绝了授权，或不是任何允许的组的成员。

INVALID_CALLBACK - 授权码缺失或格式不合法。

IDAAS_LOGIN_FAILED - 身份提供方拒绝了授权码，或签发了无效的身份令牌。

EXTERNAL_IDENTITY_UNAVAILABLE - 无法连接身份提供方；可重试。

#### Remarks

REST 对应接口：`GET /v1/auth/idaas-oauth/callback`。

### completeIdaas()

```ts
completeIdaas(completion?): Promise<AccountLogin>;
```

用一次性完成凭证换取会话。

#### Parameters

##### completion?

`string`

`callbackIdaas` 签发的一次性完成凭证。

#### Returns

`Promise`\<[`AccountLogin`](../../account-session-service/type-aliases/AccountLogin.md)\>

完成登录后的会话。

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 部署不处于 `idaas_oauth` 模式，或完成凭证缺失、格式不合法、未知或已过期。

#### Remarks

REST 对应接口：`POST /v1/auth/idaas-oauth/complete`。

### identifyOrganization()

```ts
identifyOrganization(cookie): Promise<AccountLogin>;
```

为组织 Cookie 所识别的用户登录。

#### Parameters

##### cookie

`string`

组织身份 Cookie 的值。

#### Returns

`Promise`\<[`AccountLogin`](../../account-session-service/type-aliases/AccountLogin.md)\>

所识别用户的会话。

#### Throws

AUTH_REQUIRED - 部署不处于 organization 模式，或 Cookie 为空或格式不合法。

IDAAS_LOGIN_FAILED - 身份提供方拒绝了该 Cookie，或返回了无效的主体。

EXTERNAL_IDENTITY_UNAVAILABLE - 无法连接身份提供方；可重试。

#### Remarks

REST 对应接口：`GET /v1/auth/organization`。

### organizationLogin()

```ts
organizationLogin(returnTo?): string;
```

返回组织登录页的地址。

#### Parameters

##### returnTo?

`string`

登录完成后要返回的路径；不安全的路径会被替换。

#### Returns

`string`

浏览器要跳转到的地址。

#### Throws

AUTH_REQUIRED - 部署不处于 organization 模式。

#### Remarks

REST 对应接口：`GET /v1/auth/organization`。

### restore()

```ts
restore(session): Promise<AccountLogin>;
```

返回外部会话令牌对应的会话。

#### Parameters

##### session

`string`

外部会话令牌。

#### Returns

`Promise`\<[`AccountLogin`](../../account-session-service/type-aliases/AccountLogin.md)\>

状态为 `authenticated` 的会话。

#### Throws

AUTH_REQUIRED - 会话令牌格式不合法或未知。

PROJECT_FORBIDDEN - 部署所属的项目与会话不匹配。

### sessionRemainingMs()

```ts
sessionRemainingMs(session, renew): AccountResult<number>;
```

只有用户的显式操作才能延长有效账号会话的空闲截止时间。

#### Parameters

##### session

`string`

会话令牌。

##### renew

`boolean`

为 `true` 时延长空闲截止时间，但不超过绝对生命周期；只允许在用户显式操作时使用。

#### Returns

`AccountResult`\<`number`\>

距离会话过期的剩余毫秒数。

#### Throws

AUTH_REQUIRED - 会话未知、已过期，或仅用于设置密码。

#### Inherited from

[`AccountSessionLifetime`](../../account-session-service/interfaces/AccountSessionLifetime.md).[`sessionRemainingMs`](../../account-session-service/interfaces/AccountSessionLifetime.md#sessionremainingms)
