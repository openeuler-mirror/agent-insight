# Interface: InstallationAccountService

把用户名绑定到用于安装采集器的平台账号。

## Remarks

调用方：`apps/server/src/controllers/foundation/device-management/client-install-download.ts`。

## Methods

### authorize()

```ts
authorize(username): Promise<InstallationAccount>;
```

把用户名绑定到无需登录会话即可安装采集器的平台账号。
按需创建账号，拒绝管理员和已停用的账号，并签发采集密钥。

#### Parameters

##### username

`string`

要绑定的用户名；1 到 128 个字符，以字母或数字开头。

#### Returns

`Promise`\<[`InstallationAccount`](InstallationAccount.md)\>

被绑定的账号及其采集密钥。

#### Throws

ACCOUNT_USERNAME_INVALID - 用户名格式不合法。

ACCOUNT_NOT_FOUND - 账号无法创建。

INSTALL_ACCOUNT_FORBIDDEN - 该账号是管理员。

INSTALL_ACCOUNT_DISABLED - 该账号已停用。

INSTALL_ACCOUNT_UNAVAILABLE - 无法签发采集密钥；可重试。

#### Remarks

REST 对应接口：`GET /v1/platform/installers/{variant}?username={username}`。

#### Example

```ts
import type { InstallationAccountService } from './installation-account-service';

declare const service: InstallationAccountService;
declare const username: string;

const account = await service.authorize(username);
console.log(account.principalId === '' ? 'missing' : 'bound');
```
