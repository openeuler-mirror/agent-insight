# Interface: ReadSession

在一个快照内运行读语句；回调中的每次查询都观察到同一份已提交状态。

## Remarks

调用方：事务运行器把它传给 `read` 回调，也传给 `transaction` 回调，在后者的回调中它是 `WriteSession`。

## Extended by

- [`WriteSession`](WriteSession.md)

## Methods

### query()

```ts
query<P, R>(statement, params): Promise<readonly R[]>;
```

运行一条读语句。

#### Type Parameters

##### P

`P`

用于推导参数值的输入。

##### R

`R`

单个返回行的形状。

#### Parameters

##### statement

[`Statement`](Statement.md)\<`"read"`, `P`, `R`\>

已登记的读语句。

##### params

`NoInfer`\<`P`\>

由语句的参数函数映射为绑定值的输入。

#### Returns

`Promise`\<readonly `R`[]\>

语句返回的全部行。
