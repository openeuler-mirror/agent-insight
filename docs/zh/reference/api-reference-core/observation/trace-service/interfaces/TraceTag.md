# Interface: TraceTag

为调用方存储的标签。

## Extends

- [`TraceTagDraft`](TraceTagDraft.md)

## Properties

### color

```ts
readonly color: string;
```

填充颜色，格式为 `#rrggbb`；按小写存储。

#### Inherited from

[`TraceTagDraft`](TraceTagDraft.md).[`color`](TraceTagDraft.md#color)

### description

```ts
readonly description: string | null;
```

自由文本；没有描述时为 `null`。

#### Inherited from

[`TraceTagDraft`](TraceTagDraft.md).[`description`](TraceTagDraft.md#description)

### id

```ts
readonly id: string;
```

服务端分配的 UUID。

### kind

```ts
readonly kind: TraceTagKind;
```

标签的用途。

#### Inherited from

[`TraceTagDraft`](TraceTagDraft.md).[`kind`](TraceTagDraft.md#kind)

### name

```ts
readonly name: string;
```

标签名称；存储前去除首尾空白，在同一范围和类型内唯一。

#### Inherited from

[`TraceTagDraft`](TraceTagDraft.md).[`name`](TraceTagDraft.md#name)

### usageCount

```ts
readonly usageCount: number;
```

绑定该标签的执行数。
