# Type Alias: AnalyticalDeleteContract

```ts
type AnalyticalDeleteContract = 
  | {
  completion: "accepted";
}
  | {
  completion: "confirmed";
};
```

声明删除操作在何时报告完成。

## Union Members

### Type Literal

```ts
{
  completion: "accepted";
}
```

受理后可用操作约定的标识查询删除进度。

### Type Literal

```ts
{
  completion: "confirmed";
}
```

后端确认在约定范围内生效后返回，可重放且旧版本的迟到写回不会恢复已删除对象。
