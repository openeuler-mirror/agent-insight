# Interface: VerificationScore

一次验证在一组测试用例上的得分。

## Extended by

- [`VerificationRound`](VerificationRound.md)

## Properties

### failedCaseIds?

```ts
failedCaseIds?: string[];
```

未通过的测试用例。

### improved

```ts
improved: number;
```

之前失败、现在通过的测试用例。

### initial

```ts
initial: number;
```

在来源实验中通过的测试用例。

### passed

```ts
passed: number;
```

现在通过的测试用例。

### protectedDrops?

```ts
protectedDrops?: number;
```

失去评估器通过项，或合格分数下降的用例；可能与 regressed 重叠。

### regressed

```ts
regressed: number;
```

之前通过、现在失败的测试用例。

### total

```ts
total: number;
```

测试用例数。
