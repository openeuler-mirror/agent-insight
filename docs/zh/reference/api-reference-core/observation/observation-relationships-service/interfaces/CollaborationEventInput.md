# Interface: CollaborationEventInput

框架上报的协作事件。

## Properties

### collaborationId

```ts
readonly collaborationId: string;
```

事件所属的协作；最多 128 个字符。

### content?

```ts
readonly content?: string;
```

交接的内容；最多 4000 个字符。

### description

```ts
readonly description: string;
```

交接的描述；最多 500 个字符。

### eventId

```ts
readonly eventId: string;
```

在协作内唯一的事件 id；最多 128 个字符。

### fromLocator?

```ts
readonly fromLocator?: ObservationValue;
```

事件在发起会话内的定位信息，按上报原样保留。

### fromSessionId

```ts
readonly fromSessionId: string;
```

发起交接的会话；最多 512 个字符。

### observedAt?

```ts
readonly observedAt?: string;
```

观察到交接的时间，可解析的日期字符串。

### toSessionId

```ts
readonly toSessionId: string;
```

接收交接的会话；最多 512 个字符。
