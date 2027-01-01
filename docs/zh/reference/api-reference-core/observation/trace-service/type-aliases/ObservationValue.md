# Type Alias: ObservationValue

```ts
type ObservationValue = 
  | string
  | number
  | boolean
  | null
  | readonly ObservationValue[]
  | {
[key: string]: ObservationValue;
};
```

Span 属性的值，与 JSON 兼容。
