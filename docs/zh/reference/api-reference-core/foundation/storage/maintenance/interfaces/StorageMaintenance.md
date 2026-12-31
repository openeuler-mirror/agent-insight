# Interface: StorageMaintenance

从部署进程检查并升级一个数据库组件的模式。

## Remarks

调用方：执行迁移的部署进程。本模块目前还没有该契约的实现；`packages/core/foundation/storage/runtime/platform-runtime.ts` 中的 `migratePlatformStorage` 通过各后端专用的函数执行平台迁移。

## Methods

### initializeEmpty()

```ts
initializeEmpty(): Promise<SchemaState>;
```

取得维护独占保护，复查目标为空后初始化。

#### Returns

`Promise`\<[`SchemaState`](SchemaState.md)\>

空数据库初始化后的模式状态。

### inspect()

```ts
inspect(): Promise<SchemaState>;
```

读取已应用和所要求的模式版本。

#### Returns

`Promise`\<[`SchemaState`](SchemaState.md)\>

调用时刻的版本。

### migrate()

```ts
migrate(input): Promise<SchemaState>;
```

和普通写入使用同一迁移协调范围，独占期间暂停受影响的业务写入。
取得独占保护后重新核对当前版本和备份证据。确认迁移已生效后才报告目标版本。

#### Parameters

##### input

迁移的起止版本和备份证据。

###### backupEvidence

\{
  `id`: `string`;
  `kind`: `"sqlite-backup"` \| `"verified-manifest"`;
\}

数据库备份已存在的证据。

###### backupEvidence.id

`string`

备份证据的标识符。

###### backupEvidence.kind

`"sqlite-backup"` \| `"verified-manifest"`

备份证据的类型；由后端校验其期望的格式。

###### expectedVersion

`string`

迁移开始时数据库应处于的版本。

###### targetVersion

`string`

要迁移到的版本。

#### Returns

`Promise`\<[`SchemaState`](SchemaState.md)\>

迁移后的模式状态；迁移生效后 `currentVersion` 等于 `targetVersion`。

### plan()

```ts
plan(): Promise<readonly object[]>;
```

按应用顺序列出后端的每一个迁移。

#### Returns

`Promise`\<readonly `object`[]\>

每个迁移的版本和校验和，不论是否已应用。
