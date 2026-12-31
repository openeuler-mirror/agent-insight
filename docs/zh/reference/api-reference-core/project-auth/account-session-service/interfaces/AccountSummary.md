# Interface: AccountSummary

管理员看到的单个本地账号。

## Properties

### createdAt

```ts
createdAt: string;
```

创建时间，ISO 8601 UTC 字符串。

### disabled

```ts
disabled: boolean;
```

账号已被停用、无法再登录时为 `true`。

### hasPassword

```ts
hasPassword: boolean;
```

目前恒为 `true`；没有实现返回 `false`。

### isAdmin

```ts
isAdmin: boolean;
```

部署的管理员账号为 `true`。

### passwordUpdatedAt

```ts
passwordUpdatedAt: string | null;
```

最近一次修改密码的时间，ISO 8601 字符串；首次设置密码之前为 `null`。

### username

```ts
username: string;
```

账号登录时使用的名称。
