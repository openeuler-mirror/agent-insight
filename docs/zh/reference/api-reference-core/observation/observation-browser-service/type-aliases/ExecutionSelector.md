# Type Alias: ExecutionSelector

```ts
type ExecutionSelector = 
  | {
  executionId: string;
}
  | {
  taskId: string;
}
  | {
  framework: string;
  query: string;
  timestamp: string;
};
```

选择更新或删除所作用的执行。

## Remarks

`executionId` 选中一个执行；`taskId` 选中一个任务下的全部执行；`timestamp`、`framework` 和 `query` 选中这三项完全相同的执行。
