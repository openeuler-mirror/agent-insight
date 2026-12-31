# Interface: ObservationProcessor

在声明的阶段转换标准化 Span。

## Remarks

调用方：目前没有宿主管线调用处理器。

## Properties

### key

```ts
readonly key: string;
```

标识该处理器的键。

### stage

```ts
readonly stage: "after-normalize";
```

处理器运行的阶段；目前只定义了 `after-normalize`。

### version

```ts
readonly version: string;
```

处理器的版本。

## Methods

### process()

```ts
process(context, spans): AsyncIterable<ObservationSpan>;
```

转换一个标准化 Span 流。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### spans

`AsyncIterable`\<[`ObservationSpan`](ObservationSpan.md)\>

由 `ObservationAdapter` 产出的标准化 Span。

#### Returns

`AsyncIterable`\<[`ObservationSpan`](ObservationSpan.md)\>

转换后的 Span，保持流中的顺序。
