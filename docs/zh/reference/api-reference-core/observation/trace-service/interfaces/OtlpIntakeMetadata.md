# Interface: OtlpIntakeMetadata

在 HTTP 入口得到、随批次一起存储的观测信息。

## Extended by

- [`OtlpIngestionRequest`](../../telemetry-ingestion-service/interfaces/OtlpIngestionRequest.md)

## Properties

### captureUsername?

```ts
readonly captureUsername?: string;
```

认证该请求的个人采集密钥的用户名。

### observedIp?

```ts
readonly observedIp?: string;
```

发送方的公网 IP；私网或保留地址时缺省。
