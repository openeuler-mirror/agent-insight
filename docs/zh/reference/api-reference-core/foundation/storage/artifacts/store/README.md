# artifacts/store

定义按内容寻址的文件制品存储，业务模块通过引用持久化并读取制品。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ArtifactStore](interfaces/ArtifactStore.md) | 按 SHA-256 摘要存储制品内容；同一工作区内的相同内容只存储一次。 |
