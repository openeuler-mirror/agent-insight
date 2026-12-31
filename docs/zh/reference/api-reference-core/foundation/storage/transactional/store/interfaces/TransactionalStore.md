# Interface: TransactionalStore\<C\>

业务层入口。一个注册操作在存储宿主的一条连接内完成，不传递 SQL 或远程回调。

## Remarks

权限范围：上下文必须携带指定操作的范围所要求的标识；随后操作的 `parseInput` 和处理器在同一条连接内运行。
调用方：`packages/core/observation/adapters/transactions.ts` 用登记表构造一个实例；`packages/core/observation/application/observation.ts` 等业务模块调用它。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

## Methods

### read()

```ts
read<A>(...args): Promise<OperationResult<C, A>>;
```

同一次操作的所有读取观察同一份已提交快照。

#### Type Parameters

##### A

`A` *extends* \[`operation`: `Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "snapshot" \} ? K : never \}\[keyof `C`\], `string`\>, `context`: [`StorageScopes`](../../../operations/interfaces/StorageScopes.md)\[`C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "snapshot" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"scope"`\]\], `input`: `C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "snapshot" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"input"`\]\]

一次快照操作调用的参数元组。

#### Parameters

##### args

...`A`

操作名、调用上下文，以及目录中声明的输入。

#### Returns

`Promise`\<[`OperationResult`](../../../operations/type-aliases/OperationResult.md)\<`C`, `A`\>\>

已登记快照处理器的输出。

#### Throws

STORAGE_OPERATION_UNREGISTERED - 没有登记同名的快照操作。

STORAGE_SCOPE_INVALID - 上下文缺少该操作的范围所要求的标识。

### transaction()

```ts
transaction<A>(...args): Promise<OperationResult<C, A>>;
```

确认完整提交后才返回成功。业务保护范围和幂等约定由具体操作声明。
事务失败按 StorageTransactionFailure 区分结果。提交结果未知时，。
先用原操作标识核对回执或持久状态，确认可以重放后再重试。

#### Type Parameters

##### A

`A` *extends* \[`operation`: `Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "transaction" \} ? K : never \}\[keyof `C`\], `string`\>, `context`: [`StorageScopes`](../../../operations/interfaces/StorageScopes.md)\[`C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "transaction" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"scope"`\]\], `input`: `C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "transaction" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"input"`\]\]

一次事务操作调用的参数元组。

#### Parameters

##### args

...`A`

操作名、调用上下文，以及目录中声明的输入。

#### Returns

`Promise`\<[`OperationResult`](../../../operations/type-aliases/OperationResult.md)\<`C`, `A`\>\>

已登记事务处理器的输出，在提交得到确认后才返回。

#### Throws

STORAGE_OPERATION_UNREGISTERED - 没有登记同名的事务操作。

STORAGE_SCOPE_INVALID - 上下文缺少该操作的范围所要求的标识。

STORAGE_WRITE_CONFLICT - 语句违反了唯一约束或排他约束，事务已回滚。

STORAGE_TRANSACTION_NOT_COMMITTED - 事务已回滚；`reason` 区分死锁、序列化失败、锁超时、取消、模式不匹配和存储不可用。

STORAGE_COMMIT_UNKNOWN - 提交已发送，但无法确认其结果。

#### Remarks

幂等：重试遵循指定操作的幂等规则；出现 `STORAGE_COMMIT_UNKNOWN` 后，先用原操作标识核对持久化状态。
取消：事务期间观察到中止时以 reason `cancelled` 拒绝；上下文在中止状态下调用时，会在任何语句运行前以中止原因拒绝。

#### Example

```ts
import type { TransactionalStore } from './store';
import type { StorageOperation } from '../operations';
import type { WorkspaceContext } from '../../../common/context/call-context';

type Catalog = { 'dataset.save': StorageOperation<'transaction', 'workspace', { name: string }, { id: string }> };

declare const store: TransactionalStore<Catalog>;
declare const context: WorkspaceContext;

const saved = await store.transaction('dataset.save', context, { name: 'Cases' });
```
