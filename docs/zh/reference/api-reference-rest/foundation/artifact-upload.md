# 产物上传

## 端点

### 上传已获授权的业务产物

`POST /v1/projects/{projectId}/artifacts`

请求体为未压缩的文件字节，单次上传一个文件。通过同一资源凭据重试相同文件可取得原回执。回执中的 ID 由对应业务处理器分配。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `X-Artifact-Purpose` (enum)，请求头，必填，取值 `"benchmark.execution"`、`"benchmark.evaluation"` — 上传用途：`benchmark.execution` 为执行证据，`benchmark.evaluation` 为评分证据。
- `X-Artifact-Resource` (string)，请求头，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 执行运行或评分运行编号，须与凭据绑定的资源一致。
- `X-Artifact-Name` (string)，请求头，必填，最大 128 个字符 — 文件名，最长 128 个字符。
- `X-Artifact-Sha256` (string)，请求头，必填，匹配 `^sha256:[a-f0-9]{64}$` — 文件内容的 SHA-256 摘要，格式为 `sha256:` 加 64 位十六进制字符。
- `X-Artifact-Kind` (string)，请求头，匹配 `^[a-z][a-z0-9._-]{0,63}$` — Benchmark 评分证据使用此字段，设备执行产物省略。
- `Content-Length` (integer)，请求头，必填，范围 1 到 16777216 — 实际文件字节数。部署默认上限 4 MiB，由 EVALUATION_MAX_BODY_BYTES 配置，最高 16 MiB。
- 请求体（JSON，必填）：

#### 返回

- `201` — 文件已保存并登记到指定业务资源。
  返回一个对象，字段如下：
    - `artifactId` (string)，必填 — 产物编号，由对应的业务处理器分配。
    - `sha256` (string)，必填，匹配 `^sha256:[a-f0-9]{64}$` — 文件内容的摘要。
    - `size` (integer)，必填，最小 1 — 文件的字节大小。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 上传用途或文件元数据无效。
  - `401` — 缺少有效的资源凭据。
  - `403` — 凭据与请求中的项目或资源不匹配。
  - `404` — 对应的业务资源不存在。
  - `409` — 业务运行状态或该文件的已有记录与请求冲突。
  - `413` — 文件超过单次大小上限或业务配额。
  - `422` — 文件内容、摘要或声明大小不匹配。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/artifacts"
  -H "Authorization: Bearer <ResourceBearer>"
  -H "X-Artifact-Purpose: benchmark.execution"
  -H "X-Artifact-Resource: 54f671fc-d84d-509b-afb4-03971f21446c"
  -H "X-Artifact-Name: answer.txt"
  -H "X-Artifact-Sha256: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  -H "Content-Length: 54f671fc-d84d-509b-afb4-03971f21446c"
```

响应：

```json
{
  "artifactId": "artifact-1",
  "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "size": 2048
}
```
