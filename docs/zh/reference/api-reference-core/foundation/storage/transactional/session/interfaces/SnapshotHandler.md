# Interface: SnapshotHandler\<Context, Input, Output\>

快照操作的处理器；通过会话读取并返回输出。

## Type Parameters

### Context

`Context` *extends* `RequestContext`

操作的范围所要求的调用上下文。

### Input

`Input`

操作经解析后的输入。

### Output

`Output`

操作的结果。

## Properties

### run

```ts
readonly run: (context, session, input) => Promise<Output>;
```

在一个快照内读取输出。

#### Parameters

##### context

`Context`

操作的调用上下文。

##### session

[`ReadSession`](ReadSession.md)

快照的读会话。

##### input

`Input`

操作经解析后的输入。

#### Returns

`Promise`\<`Output`\>

操作的输出。
