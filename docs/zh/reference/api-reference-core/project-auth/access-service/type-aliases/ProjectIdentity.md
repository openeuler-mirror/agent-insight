# Type Alias: ProjectIdentity

```ts
type ProjectIdentity = Pick<WorkspaceContext, "principalId" | "projectId" | "workspaceId">;
```

调用方在项目内的身份，不含请求 id。
