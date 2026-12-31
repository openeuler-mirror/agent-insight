# Interface: VersionCompare

按版本标签分组的执行对比。

## Properties

### questions

```ts
questions: object[];
```

执行提出的问题，按执行数降序排列。

#### key

```ts
key: string;
```

问题的规范化文本；输入为空时为 `__untitled__`。

#### label

```ts
label: string;
```

问题的展示文本。

#### taskCompletionScoreAvg

```ts
taskCompletionScoreAvg: number | null;
```

该问题的平均答案分数；没有执行被评分时为 `null`。

#### traceCount

```ts
traceCount: number;
```

提出该问题的执行数。

#### versionCount

```ts
versionCount: number;
```

被问及该问题的版本数。

### summary

```ts
summary: VersionMetrics & object;
```

全部版本执行的指标；`versionTagCount` 是版本标签的数量。

#### Type Declaration

##### versionTagCount

```ts
versionTagCount: number;
```

### versions

```ts
versions: (VersionMetrics & object)[];
```

每个版本标签一项。
