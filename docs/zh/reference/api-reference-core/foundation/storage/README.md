# storage 模块 API 参考

## Modules

| Module | Description |
| ------ | ------ |
| [analytical/store](analytical/store/README.md) | 定义在分析库上运行查询、追加和删除操作的分析存储、适配器访问分析库所用的客户端，以及各操作声明的保证。 |
| [artifacts/store](artifacts/store/README.md) | 定义按内容寻址的文件制品存储，业务模块通过引用持久化并读取制品。 |
| [artifacts/upload](artifacts/upload/README.md) | 定义已受理上传的元数据，以及用于预留业务标识并将其与已存储制品内容关联的目标。 |
| [cache/store](cache/store/README.md) | 定义业务模块在同一进程内共享的缓存，用于存放可重建的字节值。 |
| [maintenance](maintenance/README.md) | 定义部署进程为数据库存储组件注入的模式维护入口。 |
| [operation-registry](operation-registry/README.md) | 定义在装配时把每个目录条目绑定到其范围、输入解析器和处理器的登记表。 |
| [operations](operations/README.md) | 定义业务模块如何为存储操作命名、声明每个操作要求的身份范围，并推导出带类型的参数和结果。 |
| [storage](storage/README.md) | 定义业务模块依赖的存储契约：四个存储组件、宿主装配的提供者契约，以及转导出的操作类型。 |
| [transactional/session](transactional/session/README.md) | 定义在只读和写事务内运行 SQL 语句的宿主内部契约，以及事务型适配器登记的处理器形状。 |
| [transactional/store](transactional/store/README.md) | 定义运行已登记快照和事务操作的事务存储，以及报告其结果的失败形状。 |
