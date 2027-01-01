# artifacts/upload

定义已受理上传的元数据，以及用于预留业务标识并将其与已存储制品内容关联的目标。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ArtifactUploadMetadata](interfaces/ArtifactUploadMetadata.md) | 描述客户端声明的一次上传；宿主据此校验内容。 |
| [ArtifactUploadReceipt](interfaces/ArtifactUploadReceipt.md) | 把已存储制品与预留它的模块所持业务标识绑定起来的回执。 |
| [ArtifactUploadTarget](interfaces/ArtifactUploadTarget.md) | 把已受理的上传绑定到工作区，以及业务模块为它持有的预留。 |
