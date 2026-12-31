# Interface: IntegrationAccountService

解析外部用户名对应的账号。

## Remarks

调用方：`packages/core/project-auth/application/installation-account.ts`。

## Methods

### resolveOrCreate()

```ts
resolveOrCreate(username): Promise<IntegrationAccount>;
```

解析外部用户名对应的账号，账号不存在时创建一个无密码账号。
这不是只读查询：不允许创建账号的调用方应改用基于会话的账号接口。

#### Parameters

##### username

`string`

要解析的用户名；1 到 128 个字符，以字母或数字开头。

#### Returns

`Promise`\<[`IntegrationAccount`](IntegrationAccount.md)\>

已有的或新建的账号；管理员和已停用的账号会连同其标志一起返回。

#### Throws

ACCOUNT_USERNAME_INVALID - 用户名格式不合法。

ACCOUNT_NOT_FOUND - 账号无法创建。
