# Interface: StorageScopes

绑定到已验证的身份。适配器按操作重新检查授权，禁止从 HTTP body 构造。

## Remarks

`principal` 是最窄的范围，`workspace` 是最宽的范围。上下文缺少声明范围的标识时，宿主以 `STORAGE_SCOPE_INVALID` 拒绝调用。

## Properties

### principal

```ts
readonly principal: RequestContext;
```

请求级身份；携带 `principalId` 和 `requestId`，可以携带中止信号。

### project

```ts
readonly project: CallContext;
```

项目级身份；额外携带 `projectId`。

### workspace

```ts
readonly workspace: WorkspaceContext;
```

工作区级身份；额外携带 `workspaceId`。
