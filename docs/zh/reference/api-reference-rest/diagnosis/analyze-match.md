# 流程对齐

比较 Skill 记录的流程与归档执行的吻合程度。没有分析结果时 `analyzed` 为 `false`，此时没有其他字段。读取和发起共用同一路径。

## AnalysisMatch（流程对齐结果对象）

```json
{
  "analyzed": true,
  "mode": "compare",
  "usedSkillName": "order-lookup",
  "usedSkillVersion": 3,
  "interactionCount": 6,
  "currentInteractionCount": 6,
  "hasUpdate": false,
  "matchedAt": "2026-12-29T06:15:30.000Z",
  "analysisText": "流程整体吻合，第 3 步的顺序与 Skill 不一致。",
  "match": {},
  "attribution": {},
  "flowJson": "{\"steps\":[]}",
  "extractedSteps": "",
  "staticMermaid": "graph TD; A-->B",
  "dynamicMermaid": "graph TD; A-->C-->B"
}
```

### 属性

- `analyzed` 为 `false`：
  - `analyzed` (enum)，必填，取值 `false` — 是否已有分析结果；为 `false` 时不返回其他字段。
- 或 `analyzed` 为 `true`：
  - `analyzed` (enum)，必填，取值 `true` — 是否已有分析结果，固定为 `true`。
  - `mode` (enum)，必填，取值 `"compare"`、`"dynamic"` — `compare` 表示与 Skill 流程对比，`dynamic` 表示只分析动态轨迹。
  - `usedSkillName` (string) — 参与对比的 Skill 名称。
  - `usedSkillVersion` (integer)，最小 0 — 参与对比的 Skill 版本。
  - `interactionCount` (integer)，必填，最小 0 — 分析时的交互轮数。
  - `currentInteractionCount` (integer)，最小 0 — 执行当前的交互轮数。两者不一致表示执行已更新，结果可能失效。
  - `hasUpdate` (boolean) — 分析后执行是否有更新。
  - `matchedAt` (string)，format date-time — 分析时间。
  - `analysisText` (string) — 分析结论。
  - `match` (object) — 对比结果。语义对比包含带证据的映射、委派的子 Span、跳过的步骤和覆盖率；父级委派按一步计分。未配置模型时只返回归一化标签的精确匹配。
  - `attribution` (object) — 对应的 Trace 版本和证据范围。语义对比时包含流程偏差的分类及其状态；分类不可用时仍返回已核对的对齐结果。
  - `flowJson` (string) — 流程的 JSON 表示。
  - `extractedSteps` (string) — 从执行中提取的步骤。
  - `staticMermaid` (string) — Skill 流程的 Mermaid 图。
  - `dynamicMermaid` (string) — 实际执行轨迹的 Mermaid 图。

## 端点

### 读取流程对齐结果

`GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/analyze-match`

读取指定执行已归档的主 Skill 流程对齐结果。结果记录 Skill 记录流程与实际执行轨迹的吻合程度及差异依据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 读取已归档的流程对齐结果
  返回一个 [AnalysisMatch](#analysismatch流程对齐结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/analyze-match"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "analyzed": true,
  "mode": "compare",
  "usedSkillName": "order-lookup",
  "usedSkillVersion": 3,
  "interactionCount": 6,
  "currentInteractionCount": 6,
  "hasUpdate": false,
  "matchedAt": "2026-12-29T06:15:30.000Z",
  "analysisText": "流程整体吻合，第 3 步的顺序与 Skill 不一致。",
  "match": {},
  "attribution": {},
  "flowJson": "{\"steps\":[]}",
  "extractedSteps": "",
  "staticMermaid": "graph TD; A-->B",
  "dynamicMermaid": "graph TD; A-->C-->B"
}
```

### 执行流程对齐

`POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/analyze-match`

按请求体 mode 执行流程对齐：compare 模式与主 Skill 的记录流程对比，dynamic 模式只分析动态轨迹。分析完成后归档结果，供后续读取。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- 请求体（JSON，必填）：
  - `mode` (enum)，必填，取值 `"compare"`、`"dynamic"` — `compare` 表示与主 Skill 的流程对比，`dynamic` 表示只分析动态轨迹。

#### 返回

- `200` — 执行主 Skill 流程对齐或仅分析动态轨迹
  返回一个 [AnalysisMatch](#analysismatch流程对齐结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/analyze-match"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "mode": "compare"
  }'
```

响应：

```json
{
  "analyzed": true,
  "mode": "compare",
  "usedSkillName": "order-lookup",
  "usedSkillVersion": 3,
  "interactionCount": 6,
  "currentInteractionCount": 6,
  "hasUpdate": false,
  "matchedAt": "2026-12-29T06:15:30.000Z",
  "analysisText": "流程整体吻合，第 3 步的顺序与 Skill 不一致。",
  "match": {},
  "attribution": {},
  "flowJson": "{\"steps\":[]}",
  "extractedSteps": "",
  "staticMermaid": "graph TD; A-->B",
  "dynamicMermaid": "graph TD; A-->C-->B"
}
```
