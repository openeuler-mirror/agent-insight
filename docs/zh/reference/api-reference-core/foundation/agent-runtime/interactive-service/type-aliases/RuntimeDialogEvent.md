# Type Alias: RuntimeDialogEvent

```ts
type RuntimeDialogEvent = 
  | RuntimePrompt
  | {
  data: {
     error: ApiError;
     requestId: string;
  };
  event: "interaction_timeout";
};
```

传递给 `InteractiveAgentService.run` 的 `emit` 回调的事件。

## Union Members

[`RuntimePrompt`](RuntimePrompt.md)

### Type Literal

```ts
{
  data: {
     error: ApiError;
     requestId: string;
  };
  event: "interaction_timeout";
}
```

#### data

```ts
data: object;
```

过期事件的详情。

##### data.error

```ts
error: ApiError;
```

上报的错误；其错误码为 `RUNTIME_INTERACTION_TIMEOUT`。

##### data.requestId

```ts
requestId: string;
```

已过期提示的句柄。

#### event

```ts
event: "interaction_timeout";
```

表示某个提示在用户作答前已过期。

## Remarks

`event` 是判别字段：`RuntimePrompt` 事件必须展示给用户，`interaction_timeout` 表示某个提示已过期，并已代表用户以 `reject` 或 `null` 作答。
