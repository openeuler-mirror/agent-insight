# Function: overviewPlatform()

```ts
function overviewPlatform(value): string;
```

归一化平台名称以便分组。

## Parameters

### value

`string`

上报时的平台名称。

## Returns

`string`

九问的各个变体归一为 `openjiuwen`，`claudecode` 归一为 `claude`，其余返回小写名称。
