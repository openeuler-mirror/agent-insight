# Interface: OtlpWireFormat

OTLP 导出请求的传输格式属性。

## Properties

### compression

```ts
readonly compression: "gzip" | "identity";
```

未压缩的请求体为 `identity`；gzip 压缩的请求体为 `gzip`。

### maxBytes

```ts
readonly maxBytes: number;
```

解码后请求体的字节上限；HTTP 入口传入配置的请求体上限，缺省为 32 MiB。

### media

```ts
readonly media: "json" | "protobuf";
```

`application/json` 为 `json`；`application/x-protobuf` 或 `application/protobuf` 为 `protobuf`。
