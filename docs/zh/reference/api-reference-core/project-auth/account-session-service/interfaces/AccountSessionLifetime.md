# Interface: AccountSessionLifetime

账号服务共用的会话生命周期查询。

## Extended by

- [`AccountSessionService`](AccountSessionService.md)
- [`NativeExternalIdentityService`](../../external-login-service/interfaces/NativeExternalIdentityService.md)

## Properties

### sessionPolicy

```ts
readonly sessionPolicy: AccountSessionPolicy;
```

当前生效的会话限制。

## Methods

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
