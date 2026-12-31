# 评测记录

## 端点

### 读取评测记录关联的 Skill 版本

`GET /v1/projects/{projectId}/evaluation/evaluations/{evaluationId}`

读取评测记录关联的 Skill 版本。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，最小 1 个字符 — 评估记录编号。

#### 返回

- `200` — 读取评测记录关联的 Skill 版本
  返回一个对象，字段如下：
    - `evaluation` (object)，必填 — 评估记录。
      - `skillName` (string)，必填，可为 null — Skill 名称。
      - `version` (integer)，必填，最小 1 — Skill 版本号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/evaluations/eval-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "evaluation": {
    "skillName": "order-routing",
    "version": 1
  }
}
```
