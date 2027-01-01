# Type Alias: GeneratorCompletion

```ts
type GeneratorCompletion = object;
```

一次生成的结果。

## Remarks

`done` 表示草稿已更新，此时 `text` 为被更新的文件；`cancelled` 表示生成被停止，不带文本。

## Properties

### mode

```ts
mode: "done" | "cancelled";
```

### text?

```ts
text?: string;
```
