# Interface: AnalyticalQueryClient

向分析库发送一条 SQL 语句；内置实现通过 HTTP 访问 ClickHouse。

## Remarks

调用方：`packages/core/observation/adapters/clickhouse-projection.ts`、`packages/core/observation/adapters/clickhouse-browser-index.ts`、`packages/core/observation/adapters/clickhouse-trace-summaries.ts`、`packages/core/observation/adapters/trace-visibility-projection.ts`、`packages/core/observation/adapters/trace-deletion-records.ts`。
超时：内置客户端默认在 10 秒后中止请求。

## Methods

### execute()

```ts
execute(
   sql, 
   parameters?, 
   rows?, 
   external?
): Promise<string>;
```

执行一条语句并返回原始响应。

#### Parameters

##### sql

`string`

语句；传入 `rows` 时各行紧跟在请求体中的语句之后，传入 `external` 时语句作为查询参数发送。

##### parameters?

`Record`\<`string`, `string`\>

查询参数，每一项都作为后端的 `param_<name>` 查询参数发送。

##### rows?

readonly `unknown`[]

要插入的行，以 JSON 行追加在语句之后。

##### external?

`Readonly`\<`Record`\<`string`, [`AnalyticalExternalTable`](AnalyticalExternalTable.md)\>\>

按名称索引的外部表；不能与 `rows` 同时使用。

#### Returns

`Promise`\<`string`\>

文本形式的响应体；由调用方按语句要求的格式解析。

#### Example

```ts
import type { AnalyticalQueryClient } from './store';

declare const client: AnalyticalQueryClient;

const lines = await client.execute('SELECT count() AS n FROM events WHERE project = {project:String} FORMAT JSONEachRow', { project: 'default' });
```
