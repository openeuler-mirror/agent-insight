# Interface: VerificationRound

一轮优化的得分和草稿。

## Extends

- [`VerificationScore`](VerificationScore.md)

## Properties

### experiments

```ts
experiments: (VerificationScore & object)[];
```

每个来源实验一个得分，并标明产生它的实验。

### failedCaseIds?

```ts
failedCaseIds?: string[];
```

未通过的测试用例。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`failedCaseIds`](VerificationScore.md#failedcaseids)

### improved

```ts
improved: number;
```

之前失败、现在通过的测试用例。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`improved`](VerificationScore.md#improved)

### initial

```ts
initial: number;
```

在来源实验中通过的测试用例。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`initial`](VerificationScore.md#initial)

### passed

```ts
passed: number;
```

现在通过的测试用例。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`passed`](VerificationScore.md#passed)

### protectedDrops?

```ts
protectedDrops?: number;
```

失去评估器通过项，或合格分数下降的用例；可能与 regressed 重叠。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`protectedDrops`](VerificationScore.md#protecteddrops)

### regressed

```ts
regressed: number;
```

之前通过、现在失败的测试用例。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`regressed`](VerificationScore.md#regressed)

### round

```ts
round: number;
```

轮次序号，从 1 开始。

### summary

```ts
summary: string;
```

该轮草稿的摘要。

### total

```ts
total: number;
```

测试用例数。

#### Inherited from

[`VerificationScore`](VerificationScore.md).[`total`](VerificationScore.md#total)
