# Interface: TraceVerificationTarget

重新执行某个来源实验的测试用例的设备。

## Properties

### agent

```ts
agent: string;
```

执行测试用例的 Agent；必须与设备一致。

### agentTimeoutSeconds

```ts
agentTimeoutSeconds: number;
```

单次执行的超时时间，单位为秒；取值 30 到 300。

### executionTarget

```ts
executionTarget: string;
```

执行运行的设备。

### model?

```ts
model?: string;
```

要使用的模型；必须是设备支持的模型。

### sourceExperimentId

```ts
sourceExperimentId: string;
```

产生来源 Trace 的实验。
