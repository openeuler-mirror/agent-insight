# 优化候选

从故障诊断报告或其中的具体建议出发，基于指定的 Skill 版本生成优化候选。服务端核验建议与 Skill 版本的关联后保存候选并返回编号；之后可按编号提交复测计划，复测沿用来源实验的用例和评估器。

## 端点

### 创建优化候选

`POST /v1/projects/{projectId}/optimization/candidates`

选择故障诊断报告或其中的具体建议，基于指定的 Skill 版本生成优化候选。服务端核验建议与 Skill 版本的关联，保存候选并返回编号。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 和 DIAGNOSIS_WORKSPACE_MOCK=1；校验已完成诊断、调用者和固定 Skill 版本后保存模拟候选。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - 包含 `diagnosisId`、`skill`：
    - `diagnosisId` (string)，必填，最小 1 个字符 — 故障诊断报告的编号，候选基于该报告中的建议生成。
    - `skill` ([Asset](common.md#asset资源引用对象))，必填
    - `selection` (object) — 按诊断报告中发现的顺序选择需要纳入草案的条目。提交的 Skill 版本及内容摘要必须与这些发现的记录一致。
      - `findings` (array of integer)，必填，范围 1 到 30 项 — 报告 findings 数组的零起始下标。
      - `constraints` (string)，最大 8000 个字符 — 生成候选时须遵守的约束或补充要求，例如保持现有接口不变。
  - 或 包含 `skill`、`sourcePoints`：
    - `skill` ([Asset](common.md#asset资源引用对象))，必填
    - `verificationMode` (enum)，取值 `"platform"`、`"manual"` — 没有可重跑实验的建议支持自行验证。显式选择平台验证时，复测计划应逐个提供轨迹来源的执行配置。
    - `sourcePoints` (array of object)，必填，范围 1 到 30 项 — 只接受故障诊断报告和建议序号组成的引用。服务端从报告读取建议及其关联实验。
      - 每一项：
        - `diagnosisId` (string)，必填，范围 1 到 256 个字符 — 该条建议所在的诊断报告编号。
        - `findingIndex` (integer)，必填，最小 0 — 诊断建议的原始序号，从 0 开始。
    - `constraints` (string)，最大 8000 个字符 — 生成候选时须遵守的约束或补充要求，例如保持现有接口不变。

#### 返回

- `201` — 成功
  返回一个对象：`id` (string)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 分类错误及唯一定位编号
  - `401` — 分类错误及唯一定位编号
  - `403` — 分类错误及唯一定位编号
  - `404` — 分类错误及唯一定位编号
  - `409` — 分类错误及唯一定位编号
  - `429` — 分类错误及唯一定位编号
  - `503` — 分类错误及唯一定位编号

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/candidates"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: e1b95316-489a-a7a0-acdc-384ccbb06ee6"
  -d '{
    "diagnosisId": "diag-42",
    "skill": {
      "id": "skill-1",
      "revision": "v3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }'
```

响应：

```json
{
  "id": "candidate-42"
}
```

### 提交复测

`POST /v1/projects/{projectId}/optimization/candidates/{candidateId}/retests`

按候选编号提交复测。请求体二选一：`plan` 为复测计划时沿用来源实验的评测集和评估器，只重新评分或重新执行后评分；`plan.mode` 为 `source_experiments` 时按来源实验逐轮验证候选稿。受理后返回复测任务编号，结果通过候选记录读取。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；保存已登记候选的复验计划与模拟结果，可在候选列表读回，不发出真机任务。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `candidateId` (string)，路径，必填，最小 1 个字符 — 候选编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - 包含 `plan`：
    - `plan` (`JobSpec`)，必填 — 复测计划，沿用来源实验的评测集和评估器，对候选稿只重新评分或重新执行后再评分。
  - 或 包含 `plan`：
    - `plan` (object)，必填 — 逐轮验证计划：沿用来源实验的用例和评估器，每轮基于前一轮的结果生成新的候选稿并重新执行来源实验。
      - `mode` (enum)，必填，取值 `"source_experiments"` — 复测模式，固定为 `source_experiments`，表示沿用来源实验的用例和评估器，对候选稿逐轮执行并评分。
      - `sources` (array of string)，必填，范围 1 到 30 项 — 包含所有已核验可复测的来源实验，每个来源仅出现一次。无可执行来源的诊断建议不增加复测实验。
      - `traceTargets` (array of `TraceVerificationTarget`)，最大 30 项 — 每个轨迹实验独立配置一次。数据集实验沿用原配置，无需传入。重试复用确认过的配置。
        - 每一项：
          - `sourceExperimentId` (string)，必填，范围 1 到 256 个字符 — 作为复测来源的实验编号，轨迹实验须逐个配置。
          - `agent` (string)，必填，范围 1 到 256 个字符 — 重新执行轨迹时使用的 Agent 名称。
          - `executionTarget` (string)，必填，范围 1 到 256 个字符 — 重新执行轨迹的执行端标识，取值见执行目标列表。
          - `model` (string)，范围 1 到 256 个字符 — 重新执行轨迹时使用的模型；省略时使用执行端的默认模型。
          - `agentTimeoutSeconds` (integer)，必填，范围 30 到 300 — 单次 Agent 执行的超时时间，单位为秒。
      - `maxRounds` (integer)，必填，范围 1 到 10 — 最多验证的候选轮数；每轮基于前一轮的结果生成新的候选稿并重新执行来源实验。
      - `goal` (integer)，必填，范围 1 到 100 — 提前停止的目标通过率，按全部来源实验的用例总数计算。
      - `scoreThreshold` (integer)，范围 0 到 100，默认 `80` — 新复测省略时按 80 分受理，与显式传入 80 等价。原实验和复测中所有评估器均须达到该分数，且有明确通过标准的评估器须判定通过。仅已受理且未保存阈值的历史任务在重试时沿用满分规则。
      - `patience` (integer)，必填，范围 0 到 10 — 自最佳轮次之后连续多少轮没有提升时停止；为 0 表示不因停滞而停止。
      - `protect` (boolean)，必填 — 启用保护时，原来通过的用例不能退化。包括默认阈值在内，采用分数阈值的任务还要求原来通过的评估器仍通过，原来达到阈值的得分不下降。
      - `early` (boolean)，必填 — 某一轮达到 `goal` 指定的目标通过率后是否提前停止。
    - `files` (object，值为 string) — 调用方自行准备的候选稿文件，作为第 1 轮验证的候选稿；省略时使用服务端已生成的候选稿。

#### 返回

- `202` — 成功
  返回一个对象：`id` (string)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 分类错误及唯一定位编号
  - `401` — 分类错误及唯一定位编号
  - `403` — 分类错误及唯一定位编号
  - `404` — 分类错误及唯一定位编号
  - `409` — 分类错误及唯一定位编号
  - `429` — 分类错误及唯一定位编号
  - `503` — 分类错误及唯一定位编号

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/candidates/skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb/retests"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: e34fc1d6-747a-2906-7feb-639313f1e865"
  -d '{
    "plan": {
      "mode": "execute_then_score",
      "dataset": {
        "id": "dataset-7",
        "revision": "2",
        "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      },
      "executionTarget": "agent:default",
      "evaluators": [
        {
          "key": "preset-agent-task-completion",
          "version": "1.0.0"
        }
      ]
    }
  }'
```

响应：

```json
{
  "id": "skill-retest-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb"
}
```
