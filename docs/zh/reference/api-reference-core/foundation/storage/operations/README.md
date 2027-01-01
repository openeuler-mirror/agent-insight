# operations

定义业务模块如何为存储操作命名、声明每个操作要求的身份范围，并推导出带类型的参数和结果。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [StorageOperation](interfaces/StorageOperation.md) | 类型目录由调用模块提供。宿主把固定操作名绑定到参数校验、授权和对应后端操作。 |
| [StorageScopes](interfaces/StorageScopes.md) | 绑定到已验证的身份。适配器按操作重新检查授权，禁止从 HTTP body 构造。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [OperationArgs](type-aliases/OperationArgs.md) | 每一组参数由同一个操作名决定，操作名为联合类型时也不能混搭输入和身份。 |
| [OperationCatalog](type-aliases/OperationCatalog.md) | 把稳定的操作名映射到各自的声明；模块把它作为 `C` 传给存储和登记表类型。 |
| [OperationResult](type-aliases/OperationResult.md) | 从操作的参数元组中提取其输出类型。 |
| [StorageOperationKind](type-aliases/StorageOperationKind.md) | 存储操作的类型；类型决定运行该操作的存储方法，以及宿主提供的保证。 |
