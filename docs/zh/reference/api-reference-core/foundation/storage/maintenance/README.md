# maintenance

定义部署进程为数据库存储组件注入的模式维护入口。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [SchemaState](interfaces/SchemaState.md) | 只注入受运维授权的部署进程。迁移版本和证据格式由对应后端校验。 |
| [StorageMaintenance](interfaces/StorageMaintenance.md) | 从部署进程检查并升级一个数据库组件的模式。 |
