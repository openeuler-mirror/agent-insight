# Interface: DiagnosisOptimizationFinding

优化所处理的诊断发现之一。

## Properties

### code?

```ts
code?: string;
```

发现的代码。

### evidence?

```ts
evidence?: readonly object[];
```

支持该发现的 Trace，每条都带有保存证据的制品。

### index

```ts
index: number;
```

该发现 在诊断中的索引。
