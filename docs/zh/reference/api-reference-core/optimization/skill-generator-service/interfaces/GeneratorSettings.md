# Interface: GeneratorSettings

一次生成所用的模型和场景。

## Properties

### modelConfigId

```ts
modelConfigId: string | null;
```

要使用的模型配置；为 `null` 时选用账号的当前配置，没有配置时使用 Agent 运行时。

### scenario

```ts
scenario: "general" | "ops";
```

`general` 适用于任何主题；`ops` 要求包含检查、风险说明和验证步骤。

### webSearchEnabled

```ts
webSearchEnabled: boolean;
```

为 `true` 时用消息的前 400 个字符进行网页搜索，并把结果加入提示词。
