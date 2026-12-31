# Interface: DiagnosisFindingSelection

优化所使用的诊断发现。

## Properties

### constraints?

```ts
readonly constraints?: string;
```

优化必须遵守的约束；最多 8000 个字符。

### findings

```ts
readonly findings: readonly number[];
```

要使用的发现的索引；缺省时使用全部发现。
