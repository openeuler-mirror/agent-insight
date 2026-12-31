# Interface: CacheStore

键按授权工作区隔离。未命中时调用者应能重建数据。

## Remarks

内置的内存缓存在达到条数或字节上限时淘汰最久未使用的条目，并且不存储单独就超过字节上限的值。
调用方：`apps/server/src/controllers/foundation/storage/readiness.ts`。

## Methods

### delete()

```ts
delete(context, key): Promise<void>;
```

丢弃缓存的值。

#### Parameters

##### context

`WorkspaceContext`

拥有该键的工作区。

##### key

`string`

工作区内的缓存键。

#### Returns

`Promise`\<`void`\>

#### Remarks

删除不存在的键会成功返回。

### get()

```ts
get(context, key): Promise<Uint8Array<ArrayBufferLike> | undefined>;
```

读取缓存的值。

#### Parameters

##### context

`WorkspaceContext`

拥有该键的工作区。

##### key

`string`

工作区内的缓存键；非空且不超过 512 个字符。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`\>

已存储值的副本；键不存在或存活时间已过时为 `undefined`。

#### Remarks

取消：`context.signal` 已中止时立即拒绝。

### set()

```ts
set(
   context, 
   key, 
   value, 
   ttlSeconds
): Promise<void>;
```

存储一个值，直到其存活时间结束。

#### Parameters

##### context

`WorkspaceContext`

拥有该键的工作区。

##### key

`string`

工作区内的缓存键；非空且不超过 512 个字符。

##### value

`Uint8Array`

要存储的字节；保留的是副本。

##### ttlSeconds

`number`

值保持可读的时长，单位为秒；正数。

#### Returns

`Promise`\<`void`\>

#### Remarks

取消：`context.signal` 已中止时立即拒绝。
