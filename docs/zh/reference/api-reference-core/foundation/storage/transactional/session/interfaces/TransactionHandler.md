# Interface: TransactionHandler\<Context, Input, Output\>

事务操作的处理器；声明它如何保护并发写入者，并在一个事务内完成写入。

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

### guards

```ts
readonly guards: readonly [WriteGuard, WriteGuard];
```

同一规则的写者使用一致的保护键和加锁顺序。

## Methods

### run()

```ts
run(
   context, 
   session, 
   input
): Promise<Output>;
```

在同一事务内复核写入权限。

#### Parameters

##### context

`Context`

操作的调用上下文。

##### session

[`WriteSession`](WriteSession.md)

未决事务的写会话。

##### input

`Input`

操作经解析后的输入。

#### Returns

`Promise`\<`Output`\>

操作的输出。
