# 实验评论

## Comment（评论对象）

```json
{
  "id": "1",
  "body": "评分理由",
  "author": "user-1",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "canDelete": true
}
```

### 属性

- `id` (string)，必填 — 评论编号。
- `body` (string)，必填，最大 2000 个字符 — 评论正文。
- `author` (string)，必填 — 评论作者。
- `createdAt` (string)，必填，format date-time — 评论时间。
- `canDelete` (boolean)，必填 — 当前用户是否可以删除。

## 端点

### 读取实验、用例或结果评论

`GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments`

省略两个参数读取实验级评论，指定一个参数只返回对应范围。

联调模式：普通实验使用真实持久化。EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1 时，工作台和实验式轨迹 Mock 可另行演示反馈。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，查询，最小 1 个字符 — 用例编号。
- `resultId` (string)，查询，最小 1 个字符 — 结果编号。

#### 返回

- `200` — 读取实验、用例或结果评论
  返回一个对象，字段如下：
    - `items` (array of [Comment](#comment评论对象))，必填 — 当前页的记录列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/comments?caseId=case-1&resultId=result-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 发表指定范围评论

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments`

由会话识别作者，校验用例或结果归属，评论独立于评分。

联调模式：普通实验使用真实持久化。EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1 时，工作台和实验式轨迹 Mock 可另行演示反馈。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- 请求体（JSON，必填）：
  - 情况 1：
    - `body` (string)，必填，范围 1 到 2000 个字符 — 正文。
  - 或 包含 `caseId`：
    - `body` (string)，必填，范围 1 到 2000 个字符 — 正文。
    - `caseId` (string)，必填，最小 1 个字符 — 用例编号。
  - 或 包含 `resultId`：
    - `body` (string)，必填，范围 1 到 2000 个字符 — 正文。
    - `resultId` (string)，必填，最小 1 个字符 — 结果编号。

#### 返回

- `201` — 发表指定范围评论
  返回一个 [Comment](#comment评论对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/comments"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "body": "评分理由"
  }'
```

响应：

```json
{
  "id": "1",
  "body": "评分理由",
  "author": "user-1",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "canDelete": true
}
```

### 删除本人评论

`DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments/{commentId}`

删除本人评论。

联调模式：普通实验使用真实持久化。EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1 时，工作台和实验式轨迹 Mock 可另行演示反馈。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `commentId` (string)，路径，必填，最小 1 个字符 — 评论编号。

#### 返回

- `204` — 删除本人评论
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。
