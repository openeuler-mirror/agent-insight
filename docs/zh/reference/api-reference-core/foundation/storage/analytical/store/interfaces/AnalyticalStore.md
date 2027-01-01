# Interface: AnalyticalStore\<C\>

在分析库上运行已登记的分析操作。

## Remarks

权限范围：上下文必须携带指定操作的范围所要求的标识；随后操作的 `parseInput` 和处理器使用该上下文和解析后的输入运行。
调用方：`packages/core/observation/application/observation.ts`；该存储由 `packages/core/foundation/storage/runtime/operation-host.ts` 中的 `createAnalyticalStore` 创建。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

## Methods

### append()

```ts
append<A>(...args): Promise<OperationResult<C, A>>;
```

整批持久化后返回成功。分块中断时用原标识重放，完整前不能发布。

#### Type Parameters

##### A

`A` *extends* \[`operation`: `Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-append" \} ? K : never \}\[keyof `C`\], `string`\>, `context`: [`StorageScopes`](../../../operations/interfaces/StorageScopes.md)\[`C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-append" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"scope"`\]\], `input`: `C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-append" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"input"`\]\]

一次追加操作调用的参数元组。

#### Parameters

##### args

...`A`

操作名、调用上下文，以及目录中声明的输入。

#### Returns

`Promise`\<[`OperationResult`](../../../operations/type-aliases/OperationResult.md)\<`C`, `A`\>\>

已登记追加处理器的输出。

#### Throws

STORAGE_OPERATION_UNREGISTERED - 没有登记同名的追加操作。

STORAGE_SCOPE_INVALID - 上下文缺少该操作的范围所要求的标识。

#### Remarks

幂等：重试若重现了操作 `identifyReplay` 给出的标识，就不会产生第二份逻辑数据。

### query()

```ts
query<A>(...args): Promise<OperationResult<C, A>>;
```

按登记的可见性与一致性规则读取。查询操作声明筛选、排序、分页或聚合。

#### Type Parameters

##### A

`A` *extends* \[`operation`: `Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-query" \} ? K : never \}\[keyof `C`\], `string`\>, `context`: [`StorageScopes`](../../../operations/interfaces/StorageScopes.md)\[`C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-query" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"scope"`\]\], `input`: `C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-query" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"input"`\]\]

一次查询操作调用的参数元组。

#### Parameters

##### args

...`A`

操作名、调用上下文，以及目录中声明的输入。

#### Returns

`Promise`\<[`OperationResult`](../../../operations/type-aliases/OperationResult.md)\<`C`, `A`\>\>

已登记查询处理器的输出。

#### Throws

STORAGE_OPERATION_UNREGISTERED - 没有登记同名的查询操作。

STORAGE_SCOPE_INVALID - 上下文缺少该操作的范围所要求的标识。

#### Example

```ts
import type { AnalyticalStore } from './store';
import type { StorageOperation } from '../operations';
import type { WorkspaceContext } from '../../../common/context/call-context';

type Catalog = { 'trace.page': StorageOperation<'analytical-query', 'workspace', { limit: number }, { id: string }[]> };

declare const store: AnalyticalStore<Catalog>;
declare const context: WorkspaceContext;

const page = await store.query('trace.page', context, { limit: 50 });
```

### remove()

```ts
remove<A>(...args): Promise<OperationResult<C, A>>;
```

在已授权的范围内按登记规则返回受理或生效结果。

#### Type Parameters

##### A

`A` *extends* \[`operation`: `Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-delete" \} ? K : never \}\[keyof `C`\], `string`\>, `context`: [`StorageScopes`](../../../operations/interfaces/StorageScopes.md)\[`C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-delete" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"scope"`\]\], `input`: `C`\[`Extract`\<\{ \[K in string \| number \| symbol\]: C\[K\] extends \{ kind: "analytical-delete" \} ? K : never \}\[keyof `C`\], `string`\>\]\[`"input"`\]\]

一次删除操作调用的参数元组。

#### Parameters

##### args

...`A`

操作名、调用上下文，以及目录中声明的输入。

#### Returns

`Promise`\<[`OperationResult`](../../../operations/type-aliases/OperationResult.md)\<`C`, `A`\>\>

已登记删除处理器的输出，按契约声明报告受理或生效结果。

#### Throws

STORAGE_OPERATION_UNREGISTERED - 没有登记同名的删除操作。

STORAGE_SCOPE_INVALID - 上下文缺少该操作的范围所要求的标识。
