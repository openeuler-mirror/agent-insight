# Interface: AccountScopedKeys

签发并校验账号的个人采集密钥。

## Remarks

账号密码变更或账号被停用后，密钥随之失效。

## Methods

### issue()

```ts
issue(principalId): Promise<string | undefined>;
```

为账号签发采集密钥。

#### Parameters

##### principalId

`string`

账号的主体标识。

#### Returns

`Promise`\<`string` \| `undefined`\>

与账号绑定的签名密钥；该主体没有处于启用状态的账号时为 `undefined`。

### verify()

```ts
verify(key): Promise<
  | ProjectIdentity & object
| undefined>;
```

校验采集密钥。

#### Parameters

##### key

`string` \| `undefined`

调用方出示的密钥；可能缺省。

#### Returns

`Promise`\<
  \| [`ProjectIdentity`](../../access-service/type-aliases/ProjectIdentity.md) & `object`
  \| `undefined`\>

账号的身份和用户名；密钥格式不合法、系伪造，或是在账号变更前签发的时为 `undefined`。
