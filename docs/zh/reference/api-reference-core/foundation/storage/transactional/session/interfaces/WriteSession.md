# Interface: WriteSession

在回调的未决事务内运行读、锁定和写语句。

## Remarks

会话只在接收它的回调内部有效；之后发出的语句会被拒绝。

## Extends

- [`ReadSession`](ReadSession.md)

## Methods

### execute()

```ts
execute<P, R>(statement, params): Promise<WriteResult<R>>;
```

运行一条写语句。

#### Type Parameters

##### P

`P`

用于推导参数值的输入。

##### R

`R`

单个返回行的形状。

#### Parameters

##### statement

[`Statement`](Statement.md)\<`"write"`, `P`, `R`\>

已登记的写语句。

##### params

`NoInfer`\<`P`\>

由语句的参数函数映射为绑定值的输入。

#### Returns

`Promise`\<[`WriteResult`](WriteResult.md)\<`R`\>\>

受影响的行数和语句返回的行。

### executeMany()

```ts
executeMany<P, R>(statement, params): Promise<WriteResult<R>>;
```

整批在当前事务内执行。任一条失败时，该事务不能提交部分写入。

#### Type Parameters

##### P

`P`

用于推导参数值的输入。

##### R

`R`

单个返回行的形状。

#### Parameters

##### statement

[`Statement`](Statement.md)\<`"write"`, `P`, `R`\>

已登记的写语句。

##### params

readonly `NoInfer`\<`P`\>[]

每次执行对应一个输入。

#### Returns

`Promise`\<[`WriteResult`](WriteResult.md)\<`R`\>\>

所有执行返回的行和受影响的总行数。

### lockRows()

```ts
lockRows<P, R>(
   statement, 
   params, 
   mode
): Promise<readonly R[]>;
```

同一连接上的已存在行。空结果不能保护首次创建。锁在提交或回滚时释放。

#### Type Parameters

##### P

`P`

用于推导参数值的输入。

##### R

`R`

单个返回行的形状。

#### Parameters

##### statement

[`Statement`](Statement.md)\<`"lock"`, `P`, `R`\>

已登记的锁定语句，用于选出要保护的行。

##### params

`NoInfer`\<`P`\>

由语句的参数函数映射为绑定值的输入。

##### mode

`"exclusive"` \| `"shared"`

`exclusive` 阻止其他加锁者，`shared` 允许其他共享加锁者；PostgreSQL 协议分别使用 `FOR UPDATE` 和 `FOR SHARE`。

#### Returns

`Promise`\<readonly `R`[]\>

被锁定的行；结果为空表示这些行尚不存在。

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

#### Inherited from

[`ReadSession`](ReadSession.md).[`query`](ReadSession.md#query)
