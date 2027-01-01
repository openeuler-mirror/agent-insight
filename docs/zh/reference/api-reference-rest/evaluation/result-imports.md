# 外部评分导入

## 端点

### 导入外部算出的 Skill 分数

`POST /v1/projects/{projectId}/evaluation/result-imports`

以项目和 Skill 名保存外部评测分数，同名覆盖，返回当前项目的已登记分数个数；保存运行记录时可以按该项目和 Skill 读取。此入口供外部调用。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 8 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `scores` (object，值为 number 或 string)，必填 — 键是项目内的 Skill 名，值是数值或数值字符串。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `count` (integer)，必填，最小 0 — 数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/result-imports"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "scores": {
      "task-completion": 0.85
    }
  }'
```

响应：

```json
{
  "count": 1
}
```
