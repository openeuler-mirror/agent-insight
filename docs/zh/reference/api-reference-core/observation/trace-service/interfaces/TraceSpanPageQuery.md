# Interface: TraceSpanPageQuery

从 Trace 中读取的 Span 窗口。

## Properties

### cursor?

```ts
readonly cursor?: string;
```

上一页返回的 `nextSpanCursor`；首页缺省。

### focus?

```ts
readonly focus?: string;
```

16 位十六进制的 Span id；它的祖先 Span 会一并加入首页。

### limit

```ts
readonly limit: number;
```

每页的 Span 数；1 到 100 的整数。
