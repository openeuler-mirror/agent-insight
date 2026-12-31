# Interface: TraceTagDraft

由调用方提供的标签字段。

## Extended by

- [`TraceTag`](TraceTag.md)

## Properties

### color

```ts
readonly color: string;
```

填充颜色，格式为 `#rrggbb`；按小写存储。

### description

```ts
readonly description: string | null;
```

自由文本；没有描述时为 `null`。

### kind

```ts
readonly kind: TraceTagKind;
```

标签的用途。

### name

```ts
readonly name: string;
```

标签名称；存储前去除首尾空白，在同一范围和类型内唯一。
