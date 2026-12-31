# Interface: ObservedLog

一条 OTLP 日志记录。

## Properties

### framework

```ts
readonly framework: string;
```

上报该日志的框架；资源属性中没有名称时为 `otlp`。

### payload

```ts
readonly payload: Readonly<Record<string, ObservationValue>>;
```

整条日志记录。

### sessionId?

```ts
readonly sessionId?: string;
```

日志所属的会话。
