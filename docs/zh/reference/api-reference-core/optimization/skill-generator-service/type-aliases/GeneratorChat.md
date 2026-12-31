# Type Alias: GeneratorChat

```ts
type GeneratorChat = 
  | {
  done: Promise<"done" | "cancelled">;
  interaction?: GeneratorInteraction;
  text: string;
  cancel(): void;
}
  | {
  completion: Promise<GeneratorCompletion>;
  events?: AsyncIterable<RuntimeDialogEvent>;
  cancel(): void;
};
```

正在运行或被回放的生成的句柄。

## Remarks

新生成返回带 `completion` 和 `events` 的成员；`events` 在 `completion` 结算前持续给出对话事件。带 `text` 和 `done` 的成员只有 mock 实现会返回。
`cancel()` 停止本进程中的这次生成，不等待结果。
