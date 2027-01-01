# Type Alias: AccountLogin

```ts
type AccountLogin = object;
```

登录或修改密码后签发的会话。

## Properties

### maxAgeSeconds

```ts
maxAgeSeconds: number;
```

会话的有效期，单位为秒；`password_setup` 为 600，其余情况为配置的最大时长。

### session

```ts
session: string;
```

不透明的会话令牌；以 Cookie 或 Bearer 凭据的形式回传。

### state

```ts
state: "authenticated" | "password_setup";
```

`authenticated` 表示完整会话；`password_setup` 表示只能用于设置密码的会话。
