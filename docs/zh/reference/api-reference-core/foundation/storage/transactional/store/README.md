# transactional/store

定义运行已登记快照和事务操作的事务存储，以及报告其结果的失败形状。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [TransactionalStore](interfaces/TransactionalStore.md) | 业务层入口。一个注册操作在存储宿主的一条连接内完成，不传递 SQL 或远程回调。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [StorageTransactionFailure](type-aliases/StorageTransactionFailure.md) | 事务存储对失败结果的统一表示。调用方还需按具体操作的幂等约定处理重试。 |
