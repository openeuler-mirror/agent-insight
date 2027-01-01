# Interface: SourceFinding

已有的工作流中仍可能包含诊断引用成为必填之前保存的发现。

## Properties

### basis?

```ts
basis?: string;
```

该发现所依据的证据。

### caseIds

```ts
caseIds: string[];
```

该发现所属的测试用例；非用例诊断时为空。

### category

```ts
category: string;
```

发现的分类。

### change

```ts
change: string;
```

该发现要求的改动。

### diagnosisId?

```ts
diagnosisId?: string;
```

包含该发现的诊断。

### digest

```ts
digest: string;
```

由发现内容派生的摘要。

### experimentId?

```ts
experimentId?: string;
```

产生来源 Trace 的实验；为诊断引用成为必填之前保存的发现保留。

### experimentName?

```ts
experimentName?: string;
```

该实验的名称；为较早的发现保留。

### findingIndex?

```ts
findingIndex?: number;
```

该发现 在诊断中的索引。

### id

```ts
id: string;
```

由发现内容派生的 id。

### reviewedAt?

```ts
reviewedAt?: string;
```

诊断的创建时间，ISO 8601 字符串。

### team?

```ts
team?: object;
```

发现所指向的团队成员执行；对团队运行得出的发现存在。

#### caseCount?

```ts
caseCount?: number;
```

#### executionSpanId?

```ts
executionSpanId?: string;
```

#### member

```ts
member: string;
```

#### revision?

```ts
revision?: string;
```

#### rootTraceId?

```ts
rootTraceId?: string;
```

#### spanId

```ts
spanId: string;
```

#### subjectId?

```ts
subjectId?: string;
```

#### traceId

```ts
traceId: string;
```

### title

```ts
title: string;
```

发现描述的第一行，或其代码。

### traceIds?

```ts
traceIds?: string[];
```

支持该发现的 Trace。

### traceSource?

```ts
traceSource?: "existing" | "generate";
```

`existing` 复用来源 Trace；`generate` 生成新的 Trace。
