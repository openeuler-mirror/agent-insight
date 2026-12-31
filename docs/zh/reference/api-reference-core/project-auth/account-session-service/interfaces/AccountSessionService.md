# Interface: AccountSessionService

用用户名和密码让用户登录，并管理本地账号。

## Remarks

权限范围：会话和账号属于部署所属的项目；账号管理需要管理员账号。
跨请求状态：会话在配置的空闲时间或绝对生命周期到期后失效；密码变更或账号停用后，该账号的会话全部失效。
调用方：`apps/server/src/controllers/project-auth/accounts.ts`、`apps/server/src/http/shared/project-request.ts`。

## Extends

- [`AccountSessionLifetime`](AccountSessionLifetime.md)

## Properties

### sessionPolicy

```ts
readonly sessionPolicy: AccountSessionPolicy;
```

当前生效的会话限制。

#### Inherited from

[`AccountSessionLifetime`](AccountSessionLifetime.md).[`sessionPolicy`](AccountSessionLifetime.md#sessionpolicy)

## Methods

### authenticate()

```ts
authenticate(session, projectId): AccountResult<ProjectIdentity>;
```

返回会话所属账号的身份。

#### Parameters

##### session

`string`

会话令牌。

##### projectId

`string`

请求所针对的项目；必须是部署所属的项目。

#### Returns

`AccountResult`\<[`ProjectIdentity`](../../access-service/type-aliases/ProjectIdentity.md)\>

该账号的身份。

#### Throws

AUTH_REQUIRED - 会话未知、已过期、属于已停用的账号，或仅用于设置密码。

PROJECT_FORBIDDEN - `projectId` 与部署所属的项目不一致。

#### Remarks

调用方：`apps/server/src/http/shared/project-request.ts` 对每个携带账号会话的请求调用它。

### changePassword()

```ts
changePassword(
   session, 
   password, 
   currentPassword?
): Promise<AccountLogin>;
```

为会话所属的账号设置新密码。

#### Parameters

##### session

`string`

会话令牌；接受仅用于设置密码的会话。

##### password

`string`

新密码；长度为 8 到 128 个字符，且不能与用户名相同。

##### currentPassword?

`string`

当前密码；账号尚未设置过密码时可以不传。

#### Returns

`Promise`\<[`AccountLogin`](../type-aliases/AccountLogin.md)\>

状态为 `authenticated` 的新会话。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

INVALID_PASSWORD - 新密码过短、过长，或与用户名相同。

CURRENT_PASSWORD_INVALID - 账号已有密码，而 `currentPassword` 缺失或不正确。

#### Remarks

跨请求状态：该账号此前签发的所有会话都失效。
REST 对应接口：`POST /v1/auth/password`。

### createAccount()

```ts
createAccount(session, input): AccountResult<AccountProvision>;
```

创建一个本地账号。

#### Parameters

##### session

`string`

管理员账号的会话令牌。

##### input

用户名、可选的密码，以及 `acknowledgeAdmin`（目前没有实现读取该字段）。

###### acknowledgeAdmin?

`boolean`

###### password?

`string`

###### username

`string`

#### Returns

`AccountResult`\<[`AccountProvision`](AccountProvision.md)\>

新账号及其初始密码。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

ACCOUNT_ADMIN_REQUIRED - 该会话对应的账号不是管理员。

ACCOUNT_USERNAME_INVALID - 用户名格式不合法。

INVALID_PASSWORD - 给出了密码，但密码不符合规则。

ACCOUNT_ALREADY_EXISTS - 已存在使用这个用户名的账号。

#### Remarks

REST 对应接口：`POST /v1/access/admin/accounts`。

### disableAccount()

```ts
disableAccount(session, username): AccountResult<void>;
```

停用账号。

#### Parameters

##### session

`string`

管理员账号的会话令牌。

##### username

`string`

要停用的账号的用户名。

#### Returns

`AccountResult`\<`void`\>

账号停用后兑现的 Promise。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

ACCOUNT_ADMIN_REQUIRED - 该会话对应的账号不是管理员。

ACCOUNT_NOT_FOUND - 没有处于启用状态的账号使用这个用户名。

ACCOUNT_SELF_DISABLE - 该账号就是调用方自己的账号。

#### Remarks

跨请求状态：该账号的会话全部失效。
REST 对应接口：`DELETE /v1/access/admin/accounts/{username}`。

### hasAdminRole()

```ts
hasAdminRole(principalId): boolean;
```

判断一个主体是否为部署的管理员。

#### Parameters

##### principalId

`string`

要检查的主体标识。

#### Returns

`boolean`

该主体是否为管理员；不检查账号是否已停用。

### importAccounts()

```ts
importAccounts(session, usernames): AccountResult<{
  created: AccountProvision[];
  skipped: object[];
}>;
```

为多个用户名创建本地账号。

#### Parameters

##### session

`string`

管理员账号的会话令牌。

##### usernames

`string`[]

要为其创建账号的用户名。

#### Returns

`AccountResult`\<\{
  `created`: [`AccountProvision`](AccountProvision.md)[];
  `skipped`: `object`[];
\}\>

已创建的账号和被跳过的用户名。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

ACCOUNT_ADMIN_REQUIRED - 该会话对应的账号不是管理员。

#### Remarks

REST 对应接口：`POST /v1/access/admin/accounts/batch`。

### listAccounts()

```ts
listAccounts(session): AccountResult<{
  accounts: AccountSummary[];
  currentUsername: string;
}>;
```

列出部署中的全部账号。

#### Parameters

##### session

`string`

管理员账号的会话令牌。

#### Returns

`AccountResult`\<\{
  `accounts`: [`AccountSummary`](AccountSummary.md)[];
  `currentUsername`: `string`;
\}\>

调用方的用户名，以及按用户名排序的账号列表（含已停用的账号）。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

ACCOUNT_ADMIN_REQUIRED - 该会话对应的账号不是管理员。

#### Remarks

REST 对应接口：`GET /v1/access/admin/accounts`。

### login()

```ts
login(username, password): Promise<AccountLogin>;
```

用用户名和密码登录。

#### Parameters

##### username

`string`

账号的用户名。

##### password

`string`

账号的密码。

#### Returns

`Promise`\<[`AccountLogin`](../type-aliases/AccountLogin.md)\>

会话；账号必须先设置密码时，其状态为 `password_setup`。

#### Throws

AUTH_RATE_LIMITED - 项目在一分钟内出现了超过 20 次登录失败。

AUTH_REQUIRED - 用户名未知、密码错误，或账号已停用。

#### Remarks

REST 对应接口：`POST /v1/auth/apikey`。

#### Example

```ts
import type { AccountSessionService } from './account-session-service';

declare const service: AccountSessionService;
declare const username: string;
declare const password: string;

const login = await service.login(username, password);
console.log(login.state, login.maxAgeSeconds);
```

### passwordMode()

```ts
passwordMode(session): AccountResult<"change" | "setup">;
```

返回会话所属账号是否必须设置密码。

#### Parameters

##### session

`string`

会话令牌；接受仅用于设置密码的会话。

#### Returns

`AccountResult`\<`"change"` \| `"setup"`\>

账号必须设置密码时为 `setup`，否则为 `change`。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

#### Remarks

REST 对应接口：`GET /v1/auth/password`。

### resetPassword()

```ts
resetPassword(
   session, 
   username, 
   password
): AccountResult<void>;
```

为账号设置新密码。

#### Parameters

##### session

`string`

管理员账号的会话令牌。

##### username

`string`

账号的用户名。

##### password

`string`

新密码；长度为 8 到 128 个字符，且不能与用户名相同。

#### Returns

`AccountResult`\<`void`\>

密码设置完成后兑现的 Promise。

#### Throws

AUTH_REQUIRED - 会话未知或已过期。

ACCOUNT_ADMIN_REQUIRED - 该会话对应的账号不是管理员。

ACCOUNT_NOT_FOUND - 没有处于启用状态的账号使用这个用户名。

INVALID_PASSWORD - 新密码不符合密码规则。

#### Remarks

跨请求状态：该账号下次登录时必须设置新密码，其现有会话全部失效。
REST 对应接口：`POST /v1/access/admin/accounts/{username}/reset-password`。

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

[`AccountSessionLifetime`](AccountSessionLifetime.md).[`sessionRemainingMs`](AccountSessionLifetime.md#sessionremainingms)
