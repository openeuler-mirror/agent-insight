# Interface: SchemaState

只注入受运维授权的部署进程。迁移版本和证据格式由对应后端校验。

## Remarks

`currentVersion` 是最后一个已应用迁移的版本；迁移版本是其文件名的前三位数字，计划按版本顺序列出迁移。

## Properties

### backend

```ts
readonly backend: "sqlite" | "postgresql" | "opengauss" | "clickhouse";
```

拥有该模式的数据库后端。

### currentVersion

```ts
readonly currentVersion: string | null;
```

最后一个已应用迁移的版本；没有任何迁移的数据库为 `null`。

### requiredVersion

```ts
readonly requiredVersion: string;
```

运行中的服务要求的版本。
