# Interface: OtlpIngestionRequest

HTTP 入口读完请求体之后的一次 OTLP 导出请求。

## Extends

- [`OtlpIntakeMetadata`](../../trace-service/interfaces/OtlpIntakeMetadata.md)

## Properties

### captureUsername?

```ts
readonly captureUsername?: string;
```

认证该请求的个人采集密钥的用户名。

#### Inherited from

[`OtlpIntakeMetadata`](../../trace-service/interfaces/OtlpIntakeMetadata.md).[`captureUsername`](../../trace-service/interfaces/OtlpIntakeMetadata.md#captureusername)

### content

```ts
readonly content: Uint8Array;
```

请求的原始请求体；可能是 gzip 压缩的。

### key?

```ts
readonly key?: string;
```

Trace 批次的幂等键；对日志和指标不起作用。

### observedIp?

```ts
readonly observedIp?: string;
```

发送方的公网 IP；私网或保留地址时缺省。

#### Inherited from

[`OtlpIntakeMetadata`](../../trace-service/interfaces/OtlpIntakeMetadata.md).[`observedIp`](../../trace-service/interfaces/OtlpIntakeMetadata.md#observedip)

### signal

```ts
readonly signal: "traces" | "logs" | "metrics";
```

请求体的 OTLP 信号；决定接入的是 Trace、日志还是指标。

### wire

```ts
readonly wire: OtlpWireFormat;
```

请求体的媒体类型、压缩方式和大小上限。
