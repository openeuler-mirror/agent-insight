# Interface: TransactionRunner\<C\>

仅用于拥有数据库连接的宿主。事务回调不得跨 RPC、返回会话或触发不可回滚的外部动作。

## Remarks

调用方：拥有数据库连接的宿主，例如 `apps/server/src/bootstrap/http.ts` 和 `apps/server/src/bootstrap/diagnosis-copilot.ts` 通过 `registerTransactions` 使用。
回调抛出的错误原样传播；数据库自身的失败以 `StorageTransactionFailure` 拒绝。

## Type Parameters

### C

`C` *extends* `RequestContext`

宿主传给每个操作的调用上下文。

## Methods

### read()

```ts
read<T>(context, work): Promise<T>;
```

回调内的查询共享一个只读快照。

#### Type Parameters

##### T

`T`

回调返回的值。

#### Parameters

##### context

`C`

调用上下文；中止信号会停止观察到它的语句。

##### work

(`session`) => `Promise`\<`T`\>

通过会话读取的回调。

#### Returns

`Promise`\<`T`\>

回调返回的值。

### transaction()

```ts
transaction<T>(context, work): Promise<T>;
```

写入前取得同一数据库各实例共享的迁移保护，在保护内复核 schema 版本，持有至提交或回滚。
PostgreSQL/openGauss 的普通写入共享同一迁移保护，业务冲突在对应记录上处理。
SQLite 由宿主保留单写行为。提交结果不明时遵循 TransactionalStore 的失败约定。

#### Type Parameters

##### T

`T`

回调返回的值。

#### Parameters

##### context

`C`

调用上下文；事务期间观察到中止信号会使其回滚。

##### work

(`session`) => `Promise`\<`T`\>

通过会话读取、锁定和写入的回调。

#### Returns

`Promise`\<`T`\>

回调返回的值，在提交得到确认后才返回。

#### Throws

STORAGE_WRITE_CONFLICT - 语句违反了唯一约束或排他约束，事务已回滚。

STORAGE_TRANSACTION_NOT_COMMITTED - 事务已回滚；`reason` 区分死锁、序列化失败、锁超时、取消、模式不匹配和存储不可用。

STORAGE_COMMIT_UNKNOWN - 提交已发送，但无法确认其结果。

#### Remarks

模式：PostgreSQL 和 openGauss 运行器在写入前于共享迁移锁下核对迁移历史；不匹配时以 reason `schema-incompatible` 拒绝。
取消：事务期间观察到中止时，以 reason `cancelled` 拒绝。

#### Example

```ts
import type { TransactionRunner } from './session';
import type { WorkspaceContext } from '../../../common/context/call-context';
import { defineStatement } from '../../runtime/statements';

declare const runner: TransactionRunner<WorkspaceContext>;
declare const context: WorkspaceContext;

const count = defineStatement<'read', Record<string, never>, { n: number }>('read', 'example.count', 'SELECT count(*) AS n FROM example', () => []);
const [{ n }] = await runner.read(context, async session => session.query(count, {}));
```
