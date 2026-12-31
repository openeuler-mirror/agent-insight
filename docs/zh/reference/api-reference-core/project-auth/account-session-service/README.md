# account-session-service

定义本地账号的契约：会话、密码、账号管理和采集密钥。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AccountProvision](interfaces/AccountProvision.md) | 由管理员创建的账号。 |
| [AccountScopedKeys](interfaces/AccountScopedKeys.md) | 签发并校验账号的个人采集密钥。 |
| [AccountSessionLifetime](interfaces/AccountSessionLifetime.md) | 账号服务共用的会话生命周期查询。 |
| [AccountSessionPolicy](interfaces/AccountSessionPolicy.md) | 账号会话的生命周期限制。 |
| [AccountSessionService](interfaces/AccountSessionService.md) | 用用户名和密码让用户登录，并管理本地账号。 |
| [AccountSummary](interfaces/AccountSummary.md) | 管理员看到的单个本地账号。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [AccountCaptureKeys](type-aliases/AccountCaptureKeys.md) | `AccountScopedKeys` 的别名。 |
| [AccountLogin](type-aliases/AccountLogin.md) | 登录或修改密码后签发的会话。 |

## Variables

| Variable | Description |
| ------ | ------ |
| [defaultAccountSessionPolicy](variables/defaultAccountSessionPolicy.md) | 创建服务时未指定策略所使用的策略：空闲 8 小时，总时长 7 天。 |
