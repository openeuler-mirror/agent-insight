# Benchmark 产物

## ArtifactReceipt（产物回执对象）

```json
{
  "artifactId": "artifact-1",
  "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "size": 1
}
```

### 属性

- `artifactId` (string)，必填，范围 1 到 256 个字符 — 制品编号。
- `sha256` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 文件内容的 SHA-256 摘要。
- `size` (integer)，必填，最小 0 — 文件大小，单位为字节。

## 端点

### 设备上传执行提交物

`POST /v1/projects/{projectId}/evaluation/benchmark/artifacts`

先校验绑定当前运行的回调凭据，再读取一个 metadata 字段和一个文件。Mock 提交物使用 submission.txt（text/plain）。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- 请求体（JSON，必填）：

#### 返回

- `201` — 文件已保存并核对摘要。重复上传相同内容返回已有标识。
  返回一个 [ArtifactReceipt](#artifactreceipt产物回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件过大
  - `415` — 不支持的媒体类型或内容编码
  - `422` — 内容或摘要校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/artifacts"
  -H "Authorization: Bearer <DeviceBearer>"
```

响应：

```json
{
  "artifactId": "artifact-1",
  "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "size": 1
}
```

### 执行评测的服务上传评分证据

`POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts`

先校验绑定当前评测运行的回调凭据，再读取一个 metadata 字段和一个文件。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，范围 1 到 256 个字符 — 评估运行编号。
- 请求体（JSON，必填）：

#### 返回

- `201` — 文件已保存并核对摘要。重复上传相同内容返回已有标识。
  返回一个 [ArtifactReceipt](#artifactreceipt产物回执对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件过大
  - `415` — 不支持的媒体类型或内容编码
  - `422` — 内容或摘要校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/evaluations/eval-1/artifacts"
  -H "Authorization: Bearer <EvaluationBearer>"
```

响应：

```json
{
  "artifactId": "artifact-1",
  "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "size": 1
}
```

### 读取执行提交物或已领取的题包

`GET /v1/projects/{projectId}/evaluation/benchmark/artifacts/{artifactId}/content`

项目成员只可以读取自己可见实验的执行产物。评分端使用独立的、按评测运行授权的提交物下载接口。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `artifactId` (string)，路径，必填，范围 1 到 256 个字符 — 制品编号。
- `view` (enum)，查询，取值 `"harbor-job-tasks"` — harbor-job-tasks 使用 Job 回调凭据读取已确认的题包，此时 artifactId 使用命令编号。
- `X-Agent-Insight-Evaluation-Id` (string)，请求头，范围 1 到 256 个字符 — 评测运行编号，评分端凭它取得下载授权。

#### 返回

- `200` — 产物原始字节。Content-Type 反映已登记类型；只允许访问当前项目并核对记录归属及摘要。
  - 响应头 `Cache-Control` (enum)，取值 `"private, no-store"`
  - 响应头 `Content-Disposition` (string)
  - 响应头 `Content-Length` (integer)，最小 0
  - 响应头 `ETag` (string)
  - `Content-Type: application/octet-stream`
  - `Content-Type: */*`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `500` — 服务内部错误

### 用户查看指定评测运行的评分证据

`GET /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts/{artifactId}/content`

用户查看指定评测运行的评分证据。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，范围 1 到 256 个字符 — 评估运行编号。
- `artifactId` (string)，路径，必填，范围 1 到 256 个字符 — 制品编号。

#### 返回

- `200` — 产物原始字节。Content-Type 反映已登记类型；只允许访问当前项目并核对记录归属及摘要。
  - 响应头 `Cache-Control` (enum)，取值 `"private, no-store"`
  - 响应头 `Content-Disposition` (string)
  - 响应头 `Content-Length` (integer)，最小 0
  - 响应头 `ETag` (string)
  - `Content-Type: application/octet-stream`
  - `Content-Type: */*`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `500` — 服务内部错误

### 评分端下载本次运行提交物

`GET /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/submissions/{artifactId}/content`

使用下发时发给评分端的一次运行凭据下载执行端已提交的文件。凭据只允许读取本次评测引用的产物。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，最大 80 个字符 — 评估运行编号。
- `artifactId` (string)，路径，必填，范围 1 到 256 个字符 — 制品编号。
- `X-Agent-Insight-Evaluation-Id` (string)，请求头，范围 1 到 256 个字符 — 评测运行编号，评分端凭它取得下载授权。

#### 返回

- `200` — 产物原始字节。Content-Type 反映已登记类型；只允许访问当前项目并核对记录归属及摘要。
  - 响应头 `Cache-Control` (enum)，取值 `"private, no-store"`
  - 响应头 `Content-Disposition` (string)
  - 响应头 `Content-Length` (integer)，最小 0
  - 响应头 `ETag` (string)
  - `Content-Type: application/octet-stream`
  - `Content-Type: */*`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `500` — 服务内部错误
