# Skill 评测诊断

根据某个 Skill 的评测结果生成诊断，指出问题并给出修改建议。模型不可用时返回基础诊断，并以 `warningCode` 标记结果不完整。

## SkillDiagnosis（Skill 诊断对象）

```json
{
  "mode": "llm",
  "problem": "Skill 没有说明订单不存在时的回复方式，导致模型自行编造。",
  "suggestion": "在 Skill 中增加订单不存在时的处理步骤。",
  "modelLabel": "default",
  "errorMessage": null
}
```

### 属性

- `mode` (enum)，必填，取值 `"llm"`、`"fallback"` — `llm` 表示由模型生成，`fallback` 表示模型不可用时返回的基础诊断。
- `problem` (string)，必填 — 问题描述。
- `suggestion` (string)，必填 — 修改建议。
- `modelLabel` (string)，可为 null — 使用的模型。
- `errorMessage` (string)，可为 null — 模型不可用时的错误说明。
- `warningCode` (string)，最小 1 个字符 — 结果不完整时的提示码。

## 端点

### 按 Skill 评测结果生成诊断

`POST /v1/projects/{projectId}/diagnosis/skill-library/{name}/analysis-diagnosis`

按 Skill 公开名称与版本读取有权查看的 A/B、用例分析、触发评测、静态合规结果。依据实际可用结果生成诊断和建议。模型不可用时返回基础诊断和 warningCode。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `version` (integer)，必填，最小 0 — Skill 版本，最小为 0。

#### 返回

- `200` — 根据 Skill 评测结果生成诊断
  返回一个对象，字段如下：
    - `diagnosis` ([SkillDiagnosis](#skilldiagnosisskill-诊断对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/skill-library/order-lookup/analysis-diagnosis"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: d459134f-e452-0c10-6911-26498f2b7209"
  -d '{
    "version": 3
  }'
```

响应：

```json
{
  "diagnosis": {
    "mode": "llm",
    "problem": "Skill 没有说明订单不存在时的回复方式，导致模型自行编造。",
    "suggestion": "在 Skill 中增加订单不存在时的处理步骤。",
    "modelLabel": "default",
    "errorMessage": null
  }
}
```
