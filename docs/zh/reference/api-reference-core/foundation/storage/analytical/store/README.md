# analytical/store

定义在分析库上运行查询、追加和删除操作的分析存储、适配器访问分析库所用的客户端，以及各操作声明的保证。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AnalyticalAppendContract](interfaces/AnalyticalAppendContract.md) | 声明追加操作如何识别重放，以及追加的数据何时可见。 |
| [AnalyticalExternalTable](interfaces/AnalyticalExternalTable.md) | 随查询一起发送、在分析库内部联接的小表。 |
| [AnalyticalQueryClient](interfaces/AnalyticalQueryClient.md) | 向分析库发送一条 SQL 语句；内置实现通过 HTTP 访问 ClickHouse。 |
| [AnalyticalReplayIdentity](interfaces/AnalyticalReplayIdentity.md) | 标识一次逻辑追加，使重试能被识别为重放。 |
| [AnalyticalStore](interfaces/AnalyticalStore.md) | 在分析库上运行已登记的分析操作。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [AnalyticalDeleteContract](type-aliases/AnalyticalDeleteContract.md) | 声明删除操作在何时报告完成。 |
| [AnalyticalHandlers](type-aliases/AnalyticalHandlers.md) | 按已登记的分析操作名绑定处理器和读写保证。 |
| [AnalyticalQueryContract](type-aliases/AnalyticalQueryContract.md) | 声明查询操作提供的一致性。 |
