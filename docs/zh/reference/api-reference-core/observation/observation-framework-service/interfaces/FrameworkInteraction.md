# Interface: FrameworkInteraction

框架会话的一个交互轮次。

## Properties

### content?

```ts
readonly content?: ObservationValue;
```

交互的文本。

### data?

```ts
readonly data?: Readonly<Record<string, ObservationValue>>;
```

交互的结构化载荷。

### role?

```ts
readonly role?: string;
```

交互的角色；`type` 缺省时用作 Span 名称。

### timestamp?

```ts
readonly timestamp?: number;
```

交互时间，Unix 毫秒。

### type?

```ts
readonly type?: string;
```

交互的类型；用作 Span 名称。
