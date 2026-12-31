# Type Alias: DialogScope

```ts
type DialogScope = object;
```

按所属工作区、对话范围和请求定位一条已存储的交互。

## Remarks

记录按项目、工作区和所有者隔离；交互只对提出它的账号可见。

## Properties

### context

```ts
context: WorkspaceContext;
```

提出该提示的账号的工作区上下文。

### requestId

```ts
requestId: string;
```

提示的句柄。

### scope

```ts
scope: RuntimeInteractionScope;
```

提出该提示的对话。
