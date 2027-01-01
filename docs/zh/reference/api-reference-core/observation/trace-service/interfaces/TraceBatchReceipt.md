# Interface: TraceBatchReceipt

跟踪一个已受理批次索引过程的回执。

## Remarks

批次等待索引或等待重试期间 `state` 为 `accepted`，索引成功后为 `indexed`，索引遇到不可重试的错误时为 `failed`。

## Properties

### errorId?

```ts
readonly errorId?: string;
```

索引失败的错误引用；只在 `state` 为 `failed` 时出现。

### receiptId

```ts
readonly receiptId: string;
```

服务端分配的 UUID。

### sha256

```ts
readonly sha256: string;
```

已存储批次字节的 SHA-256，64 位十六进制字符。

### state

```ts
readonly state: "failed" | "accepted" | "indexed";
```

批次的索引状态。
