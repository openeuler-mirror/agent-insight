# Interface: AccountProvision

由管理员创建的账号。

## Properties

### adminGranted

```ts
adminGranted: boolean;
```

目前恒为 `false`；新账号永远不会是管理员。

### initialPassword

```ts
initialPassword: string;
```

调用方给出的密码，或为激活而生成的密码；账号首次登录时必须修改。

### username

```ts
username: string;
```

新账号的用户名，已统一转为小写。
