# Type Alias: ExternalLoginMode

```ts
type ExternalLoginMode = "organization" | "idaas_oauth";
```

部署所使用的外部身份提供方的类型。

## Remarks

`organization` 通过组织 Cookie 识别用户；`idaas_oauth` 通过带 PKCE 的 OAuth 2.0 授权码流程登录。
