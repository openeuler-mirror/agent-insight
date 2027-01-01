# transactional/session

定义在只读和写事务内运行 SQL 语句的宿主内部契约，以及事务型适配器登记的处理器形状。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ReadSession](interfaces/ReadSession.md) | 在一个快照内运行读语句；回调中的每次查询都观察到同一份已提交状态。 |
| [SnapshotHandler](interfaces/SnapshotHandler.md) | 快照操作的处理器；通过会话读取并返回输出。 |
| [Statement](interfaces/Statement.md) | 由可信适配器登记的 SQL 语句；宿主绑定其参数，业务代码从不传入原始 SQL。 |
| [TransactionHandler](interfaces/TransactionHandler.md) | 事务操作的处理器；声明它如何保护并发写入者，并在一个事务内完成写入。 |
| [TransactionRunner](interfaces/TransactionRunner.md) | 仅用于拥有数据库连接的宿主。事务回调不得跨 RPC、返回会话或触发不可回滚的外部动作。 |
| [WriteGuard](interfaces/WriteGuard.md) | 每个写入口在宿主登记自己的保护依据，便于审查同一对象的其他写者。 |
| [WriteResult](interfaces/WriteResult.md) | 描述一条写语句的结果。 |
| [WriteSession](interfaces/WriteSession.md) | 在回调的未决事务内运行读、锁定和写语句。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [SnapshotHandlers](type-aliases/SnapshotHandlers.md) | 把目录中的每个快照操作映射到其处理器。 |
| [TransactionHandlers](type-aliases/TransactionHandlers.md) | 进程内适配时，每个已登记写操作必须提供对应范围、输入和结果的处理器。 |
