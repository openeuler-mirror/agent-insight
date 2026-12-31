# Interface: GeneratorInteraction

生成过程中提出的问题或权限请求。

## Properties

### answered

```ts
answered: Promise<boolean>;
```

回复被记录后兑现为 `true`；超时或被取消后兑现为 `false`。

### event

```ts
event: RuntimePrompt;
```

Agent 运行时发出的权限或问题事件。
