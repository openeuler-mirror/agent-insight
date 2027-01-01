# Interface: AnalyticalReplayIdentity

标识一次逻辑追加，使重试能被识别为重放。

## Properties

### digest

```ts
readonly digest: string;
```

被追加内容的摘要。

### key

```ts
readonly key: string;
```

被追加逻辑记录在其授权范围内的稳定键。

### revision?

```ts
readonly revision?: string;
```

记录的版本；键和版本相同但摘要不同的重试视为冲突。
