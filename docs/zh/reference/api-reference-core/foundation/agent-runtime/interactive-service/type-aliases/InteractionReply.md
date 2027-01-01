# Type Alias: InteractionReply

```ts
type InteractionReply = object & (
  | {
  kind: "permission";
  reply: "once" | "always" | "reject";
}
  | {
  kind: "question";
  reply: string[] | string[][] | null;
});
```

用户对一个待处理提示的回答，通过 `InteractiveAgentService.reply` 提交。

## Type Declaration

### requestId

```ts
requestId: string;
```

被回答提示的句柄。

### scope

```ts
scope: RuntimeInteractionScope;
```

提出该提示的对话；必须与传给 `InteractiveAgentService.run` 的 scope 一致。

## Remarks

`kind` 是判别字段，必须与被回答提示的类型一致。
