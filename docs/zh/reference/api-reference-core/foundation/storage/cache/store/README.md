# cache/store

定义业务模块在同一进程内共享的缓存，用于存放可重建的字节值。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [CacheStore](interfaces/CacheStore.md) | 键按授权工作区隔离。未命中时调用者应能重建数据。 |
