# Function: isJiuwenSpan()

```ts
function isJiuwenSpan(__namedParameters): boolean;
```

根据传入 Span 的 `attributes` 判断它是否由九问框架上报。

## Parameters

### \_\_namedParameters

`Pick`\<[`ObservationSpan`](../interfaces/ObservationSpan.md), `"attributes"`\>

## Returns

`boolean`

`jiuwenFrameworkKeys` 中的某个属性值是 `jiuwenFrameworks` 里的名称时为 `true`。
