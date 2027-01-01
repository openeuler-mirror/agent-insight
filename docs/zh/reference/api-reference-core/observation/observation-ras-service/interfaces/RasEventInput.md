# Interface: RasEventInput

按任务上报时的原样表示的一个 RAS 事件。

## Remarks

`anomaly` 上报故障，`actions` 通告恢复动作，`action_result` 上报恢复动作的结果，这三种 `type` 会参与汇总；其余取值只存储。

## Properties

### actionTypes?

```ts
readonly actionTypes?: string;
```

逗号分隔的恢复动作名称。

### anomalyKind?

```ts
readonly anomalyKind?: string;
```

异常类型。

### deliveryId

```ts
readonly deliveryId: string;
```

在任务内标识一次投递的投递 id；最多 512 个字符。

### framework?

```ts
readonly framework?: string;
```

上报该事件的框架。

### payload?

```ts
readonly payload?: ObservationValue;
```

以 JSON 形式存储的事件详情。

### rasSessionKey?

```ts
readonly rasSessionKey?: string;
```

只参与重复检测的会话键。

### severity?

```ts
readonly severity?: string;
```

异常的严重级别；`low`、`medium`、`high` 和 `critical` 参与排序。

### summary?

```ts
readonly summary?: string;
```

异常摘要。

### taskId

```ts
readonly taskId: string;
```

事件所属的任务；最多 512 个字符。

### ts?

```ts
readonly ts?: string;
```

事件时间，可解析的日期字符串或 Unix 毫秒；缺省时为服务器时间。

### type

```ts
readonly type: string;
```

事件类型。
