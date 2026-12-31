# Interface: ObservationAdapterInput

宿主读取已授权的原始批次，将输入流交给扩展。

## Extends

- [`TraceBatch`](TraceBatch.md)

## Properties

### batch

```ts
readonly batch: ArtifactRef;
```

保存已存储字节的制品。

#### Inherited from

[`TraceBatch`](TraceBatch.md).[`batch`](TraceBatch.md#batch)

### content

```ts
readonly content: AsyncIterable<Uint8Array<ArrayBufferLike>>;
```

批次的原始字节，以流的形式提供。

### mediaType

```ts
readonly mediaType: string;
```

原始字节的媒体类型。

### source

```ts
readonly source: string;
```

批次的接入来源；没有定义封闭的取值集合。

#### Inherited from

[`TraceBatch`](TraceBatch.md).[`source`](TraceBatch.md#source)
