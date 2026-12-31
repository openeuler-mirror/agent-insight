# Interface: ObservationExecutionSetSelection

服务端可信的集合；没有 HTTP 参数能选择或修改它们。

## Properties

### keys

```ts
readonly keys: readonly string[];
```

要排除的执行集合的键。

### revision

```ts
readonly revision: string;
```

读取集合条目时所到的版本；只能包含数字。
