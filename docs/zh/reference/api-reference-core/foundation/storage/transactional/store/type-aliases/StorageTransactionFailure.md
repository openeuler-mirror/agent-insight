# Type Alias: StorageTransactionFailure

```ts
type StorageTransactionFailure = Error & (
  | {
  code: "STORAGE_WRITE_CONFLICT";
  outcome: "not-committed";
  reason: "stale-version" | "conflicting-identity";
}
  | {
  code: "STORAGE_TRANSACTION_NOT_COMMITTED";
  outcome: "not-committed";
  reason:   | "deadlock"
     | "serialization"
     | "lock-timeout"
     | "timeout"
     | "unavailable"
     | "cancelled"
     | "schema-incompatible"
     | "storage-error";
}
  | {
  code: "STORAGE_COMMIT_UNKNOWN";
  outcome: "unknown";
});
```

事务存储对失败结果的统一表示。调用方还需按具体操作的幂等约定处理重试。

## Remarks

`code` 是判别字段。`STORAGE_WRITE_CONFLICT` 表示违反了唯一约束或排他约束，此时 `reason` 为 `conflicting-identity`；`stale-version` 为乐观版本校验保留，内置适配器不会产生它。`STORAGE_TRANSACTION_NOT_COMMITTED` 表示事务已回滚，`reason` 说明原因。`STORAGE_COMMIT_UNKNOWN` 表示无法确认提交的结果；重试前先用原操作标识核对持久化状态。
内置适配器抛出的是 `ApplicationError`，因此运行时可以使用 `retryable` 和错误的 `definition`。已回滚的事务可以重试，除非 reason 是 `schema-incompatible`、`cancelled` 或 `storage-error`。
