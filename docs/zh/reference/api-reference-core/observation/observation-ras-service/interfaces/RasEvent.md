# Interface: RasEvent

已存储的 RAS 事件。

## Properties

### actionTypes

```ts
readonly actionTypes: string | null;
```

逗号分隔的恢复动作名称；没有通告时为 `null`。

### anomalyKind

```ts
readonly anomalyKind: string | null;
```

异常类型；异常之外的事件为 `null`。

### deliveryId

```ts
readonly deliveryId: string;
```

上报该事件时使用的投递 id。

### framework

```ts
readonly framework: string | null;
```

上报该事件的框架；没有上报时为 `null`。

### id

```ts
readonly id: string;
```

服务端分配的 UUID。

### payloadJson

```ts
readonly payloadJson: string;
```

事件详情的 JSON 文本；没有给出 payload 时为 JSON 值 `null`。

### platform

```ts
readonly platform: string | null;
```

与 `framework` 的值相同。

### severity

```ts
readonly severity: string | null;
```

异常的严重级别；没有上报时为 `null`。

### summary

```ts
readonly summary: string | null;
```

异常摘要；没有上报时为 `null`。

### taskId

```ts
readonly taskId: string;
```

事件所属的任务。

### ts

```ts
readonly ts: string;
```

事件时间，ISO 8601 字符串。

### type

```ts
readonly type: string;
```

事件类型。
