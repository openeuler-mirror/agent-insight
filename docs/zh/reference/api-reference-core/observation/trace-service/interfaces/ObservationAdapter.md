# Interface: ObservationAdapter

把一个原始批次转换为标准化的 Span。

## Remarks

宿主保证：调用 `normalize` 之前批次已经过授权。
调用方：本仓库的服务端目前不调用该契约；实现应放在 `extensions/observation/agent-runtimes/` 下。

## Properties

### key

```ts
readonly key: string;
```

标识该适配器的键。

### version

```ts
readonly version: string;
```

适配器的版本。

## Methods

### normalize()

```ts
normalize(context, batch): AsyncIterable<ObservationSpan>;
```

把一个已授权的批次标准化为 Span。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### batch

[`ObservationAdapterInput`](ObservationAdapterInput.md)

已授权的原始批次，以流的形式传入。

#### Returns

`AsyncIterable`\<[`ObservationSpan`](ObservationSpan.md)\>

标准化后的 Span，保持流中的顺序。
