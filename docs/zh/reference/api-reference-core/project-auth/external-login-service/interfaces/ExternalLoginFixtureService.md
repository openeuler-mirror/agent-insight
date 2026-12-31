# Interface: ExternalLoginFixtureService

外部身份提供方的内存替身，用于演练登录跳转流程。

## Remarks

调用方：`apps/server/src/controllers/project-auth/accounts.ts`，在账号 mock 与外部登录 mock 模式一起启用时使用。

## Methods

### acceptCallback()

```ts
acceptCallback(mode, input): object;
```

在身份提供方的回调中完成一次登录尝试。

#### Parameters

##### mode

[`ExternalLoginMode`](../type-aliases/ExternalLoginMode.md)

本次登录尝试的登录模式。

##### input

本次尝试的 `state` 和 `binding`，以及 `identify` 签发的一次性 `code`。

###### binding?

`string`

###### code?

`string`

###### state?

`string`

#### Returns

`object`

登录完成后要返回的路径；organization 模式附带会话，其他模式附带一次性 `completion`。

##### completion?

```ts
completion?: string;
```

##### login?

```ts
login?: AccountLogin;
```

##### returnTo

```ts
returnTo: string;
```

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 本次尝试或代码未知、已过期或不匹配。

### begin()

```ts
begin(mode, returnTo?): object;
```

开始一次登录尝试。

#### Parameters

##### mode

[`ExternalLoginMode`](../type-aliases/ExternalLoginMode.md)

要演练的登录模式。

##### returnTo?

`string`

登录完成后要返回的路径；不安全的路径会被替换。

#### Returns

`object`

本次尝试的 `state`，以及必须与之一起出示的 `binding`。

##### binding

```ts
binding: string;
```

##### state

```ts
state: string;
```

### complete()

```ts
complete(completion?): AccountLogin;
```

用一次性完成凭证换取会话。

#### Parameters

##### completion?

`string`

`acceptCallback` 签发的一次性完成凭证。

#### Returns

[`AccountLogin`](../../account-session-service/type-aliases/AccountLogin.md)

完成登录后的会话。

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 完成凭证缺失、格式不合法、未知或已过期。

### identify()

```ts
identify(mode, input): Promise<string>;
```

在一次登录尝试中完成用户登录，并签发一次性代码。

#### Parameters

##### mode

[`ExternalLoginMode`](../type-aliases/ExternalLoginMode.md)

本次登录尝试的登录模式。

##### input

本次尝试的 `state` 和 `binding`，以及 mock 账号的用户名和密码。

###### binding?

`string`

###### password

`string`

###### state

`string`

###### username

`string`

#### Returns

`Promise`\<`string`\>

供本次尝试的回调使用的一次性代码。

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 本次尝试未知、已过期、正在进行或已完成授权，或绑定信息不匹配。

#### Remarks

错误：mock 账号登录的错误码原样透传。

### restore()

```ts
restore(session?): AccountLogin;
```

返回 mock 账号的会话。

#### Parameters

##### session?

`string`

要恢复的会话令牌。

#### Returns

[`AccountLogin`](../../account-session-service/type-aliases/AccountLogin.md)

恢复后的会话，状态为 `authenticated`。

#### Throws

EXTERNAL_LOGIN_STATE_INVALID - 没有传入会话。

#### Remarks

错误：mock 账号会话的错误码原样透传。
