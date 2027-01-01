# Type Alias: ExecutionPatch

```ts
type ExecutionPatch = 
  | {
  query: string;
}
  | {
  label: string;
}
  | {
  userFeedback: ObservationValue;
}
  | {
  finalResult: string;
};
```

执行中可以修改的字段。

## Remarks

`query` 替换输入，`label` 设置标签文本，`userFeedback` 存储任意反馈，`finalResult` 设置最终输出并发起重判。
