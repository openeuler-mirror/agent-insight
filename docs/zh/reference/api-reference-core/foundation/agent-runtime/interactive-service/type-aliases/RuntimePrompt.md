# Type Alias: RuntimePrompt

```ts
type RuntimePrompt = 
  | {
  data: {
     pattern?: string[];
     requestId: string;
     title: string;
  };
  event: "permission";
}
  | {
  data: {
     questions: object[];
     requestId: string;
  };
  event: "question";
};
```

Agent 在交互式运行中提出并等待用户回应的请求。

## Union Members

### Type Literal

```ts
{
  data: {
     pattern?: string[];
     requestId: string;
     title: string;
  };
  event: "permission";
}
```

#### data

```ts
data: object;
```

许可请求的详情。

##### data.pattern?

```ts
pattern?: string[];
```

该许可覆盖的路径模式，最多 8 个。

##### data.requestId

```ts
requestId: string;
```

提示的句柄；回复时把它作为 `requestId` 传入。

##### data.title

```ts
title: string;
```

展示给用户的简短描述。

#### event

```ts
event: "permission";
```

请求用户允许一次受限的工具调用。

### Type Literal

```ts
{
  data: {
     questions: object[];
     requestId: string;
  };
  event: "question";
}
```

#### data

```ts
data: object;
```

提问请求的详情。

##### data.questions

```ts
questions: object[];
```

最多 32 个问题；回复为每个问题提供一个选择。

##### data.requestId

```ts
requestId: string;
```

提示的句柄；回复时把它作为 `requestId` 传入。

#### event

```ts
event: "question";
```

请求用户回答一个或多个问题。

## Remarks

`event` 是判别字段：`permission` 请求用户允许一次受限的工具调用，`question` 请求用户回答一个或多个问题。
