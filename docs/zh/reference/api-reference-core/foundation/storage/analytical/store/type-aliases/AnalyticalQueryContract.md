# Type Alias: AnalyticalQueryContract

```ts
type AnalyticalQueryContract = 
  | {
  consistency: "latest";
}
  | {
  binding: "revision" | "cursor";
  consistency: "stable";
};
```

声明查询操作提供的一致性。

## Union Members

### Type Literal

```ts
{
  consistency: "latest";
}
```

### Type Literal

```ts
{
  binding: "revision" | "cursor";
  consistency: "stable";
}
```

#### binding

```ts
readonly binding: "revision" | "cursor";
```

后续读使用同一授权范围、筛选、排序和已发布版本。版本失效时显式返回错误。

#### consistency

```ts
readonly consistency: "stable";
```

读取当前已发布的数据。

## Remarks

`consistency` 是判别字段：`latest` 读取当前已发布的数据，`stable` 允许后续读取通过 `binding` 复用同一个已发布版本。
