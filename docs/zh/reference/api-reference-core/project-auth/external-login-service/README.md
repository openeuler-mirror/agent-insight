# external-login-service

定义通过外部身份提供方登录的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ExternalLoginFixtureService](interfaces/ExternalLoginFixtureService.md) | 外部身份提供方的内存替身，用于演练登录跳转流程。 |
| [NativeExternalIdentityService](interfaces/NativeExternalIdentityService.md) | 通过部署的外部身份提供方让用户登录，并保存其会话。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [ExternalLoginMode](type-aliases/ExternalLoginMode.md) | 部署所使用的外部身份提供方的类型。 |
