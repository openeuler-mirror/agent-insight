# REST API 通用约定

所有模块的 REST API 遵循以下约定。模块特有的约定见所属模块的概览页，端点的参数与返回值见各资源页。

- **认证**：请求头 `Authorization: Bearer <项目令牌>`，或会话 Cookie `obs_session`。平台按项目和调用者检查权限，无权访问的资源按不存在处理。使用其他凭据的端点见各模块概览页的模块约定。
- **基础路径**：`/v1/projects/{projectId}/...`，各模块的路径在此基础上追加模块前缀。`projectId` 匹配 `^[A-Za-z0-9_-]{1,128}$`，普通部署固定为 `default`。
- **请求体**：`Content-Type: application/json`。不接受压缩请求，超过大小上限的请求返回 413。
- **幂等键**：创建类操作要求请求头 `Idempotency-Key`，由可见字符组成，长度上限见各端点参数。相同键和相同参数的重放返回已受理的结果；相同键但参数不同返回 409。
- **分页**：列表接口使用 `limit` 或 `page` 加 `cursor`，响应中的 `nextCursor` 用于读取下一页。
- **错误体**：所有错误返回 `ApiError` 对象，`retryable` 表示能否按同一操作契约重试。写操作重试时沿用原幂等键。
- **实现状态**：各操作的实现状态以契约中的 `x-implementation-status` 为准，未标记的操作随所属契约。

## 状态码与错误分类

HTTP 状态码与错误分类的对应关系：

| 状态码 | 分类 | 含义 |
| --- | --- | --- |
| 400 | `invalid-input` | 参数或请求体格式无效 |
| 401 | `unauthenticated` | 凭据缺失或无效 |
| 403 | `forbidden` | 无权访问 |
| 404 | `not-found` | 资源不存在或不可见 |
| 409 | `conflict` | 幂等键冲突或状态冲突 |
| 410 | `gone` | 资源已永久移除 |
| 413 | `payload-too-large` | 请求体超过大小上限 |
| 415 | `unsupported-media` | 请求体不是未压缩的 JSON |
| 422 | `invalid-content` | 格式正确但内容不满足契约 |
| 429 | `capacity` | 容量受限 |
| 500 | `internal` | 平台内部错误 |
| 501 | `unsupported-operation` | 操作或功能不受支持 |
| 502 | `upstream-failure` | 上游返回的结果无效 |
| 503 | `unavailable` | 依赖暂时不可用 |

`401`、`403`、`413`、`415`、`429`、`500`、`502` 属于平台通用错误，任何端点都可能返回。其余错误码由各模块登记，见 [诊断 API 错误码总表](diagnosis/error-codes.md)。

## ApiError（错误对象）

```json
{
  "code": "DIAGNOSIS_RUN_NOT_FOUND",
  "error_id": "err_01J8Z3K5Q7W9X2C4V6B8N0M1P3",
  "request_id": "req_01J8Z3K5Q7W9X2C4V6B8N0M1P4",
  "message": "The diagnosis run was not found.",
  "retryable": false
}
```

### 属性

- `code` (string)，必填，最小 1 个字符 — 稳定的错误码，客户端据此分支处理。完整列表见契约的 `x-error-codes`。
- `error_id` (string)，必填，最小 1 个字符 — 本次错误的定位编号。服务端日志依据该编号关联脱敏后的详细信息。
- `request_id` (string)，必填，最小 1 个字符 — 本次请求的编号。
- `message` (string)，必填，最小 1 个字符 — 可直接展示的安全说明，不包含内部细节。
- `retryable` (boolean)，必填 — 为 `true` 时可以按同一操作契约重试。写操作重试须沿用原幂等键。
