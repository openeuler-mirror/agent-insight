# Interface: AnalyticalAppendContract\<Input\>

声明追加操作如何识别重放，以及追加的数据何时可见。

## Type Parameters

### Input

`Input`

操作经解析后的输入。

## Properties

### identifyReplay

```ts
readonly identifyReplay: (input) => AnalyticalReplayIdentity;
```

同一授权范围、键、版本和摘要的重试只产生一份逻辑数据。同键同版本改内容返回冲突。

#### Parameters

##### input

`Input`

追加操作经解析后的输入。

#### Returns

[`AnalyticalReplayIdentity`](AnalyticalReplayIdentity.md)

后续重试必须重现同一标识才会被视为重放。

### publication

```ts
readonly publication: "explicit" | "at-append";
```

允许查询的条件。显式发布的操作在外部完成标记确认后才可查询。
