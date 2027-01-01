# 优化记录

按 Skill 的基线版本读取候选记录，也可以改为读取诊断报告中的优化点。对一条候选记录可以复测、确认人工验证、发布为新版本或放弃；发布不会改变当前激活版本，已关闭的记录保留历史快照。

## Candidate（候选记录对象）

```json
{
  "id": "skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb",
  "baseVersion": 3,
  "candidateVersionLabel": "v3.1",
  "status": "retest_passed",
  "summary": "补充跨境订单的税费计算说明，并修正仓库选择条件。",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "sourceDiagnosisId": "diag-42",
  "sourceExperimentId": "exp-7",
  "verificationMode": "platform",
  "canConfirmManually": false,
  "canRetryVerification": false,
  "hasRetestableSource": true,
  "retest": {
    "experimentId": "exp-9",
    "sourceScore": 75,
    "candidateScore": 100,
    "passed": true,
    "rulesRegressed": false,
    "blockingIssues": []
  },
  "diff": [
    {
      "path": "SKILL.md",
      "before": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
      "after": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。\n\n跨境订单须先计算关税再选择口岸仓。"
    }
  ]
}
```

### 属性

- `workflow` (`ExperimentOptimization`)
  - `points` (array of [SourceFinding](#sourcefinding诊断优化点对象))，必填
  - `settings` (object)
    - `sources` (array of string)，必填，范围 1 到 30 项
    - `traceTargets` (array of `TraceVerificationTarget`)，最大 30 项
      - 每一项：
        - `sourceExperimentId` (string)，必填，范围 1 到 256 个字符 — 作为复测来源的实验编号，轨迹实验须逐个配置。
        - `agent` (string)，必填，范围 1 到 256 个字符 — 重新执行轨迹时使用的 Agent 名称。
        - `executionTarget` (string)，必填，范围 1 到 256 个字符 — 重新执行轨迹的执行端标识，取值见执行目标列表。
        - `model` (string)，范围 1 到 256 个字符 — 重新执行轨迹时使用的模型；省略时使用执行端的默认模型。
        - `agentTimeoutSeconds` (integer)，必填，范围 30 到 300 — 单次 Agent 执行的超时时间，单位为秒。
    - `maxRounds` (integer)，必填，范围 1 到 10
    - `goal` (integer)，必填，范围 1 到 100
    - `scoreThreshold` (integer)，范围 0 到 100 — 原实验与每轮复测使用的百分制评估器最低分。新复测受理时保存实际阈值，默认 80。仅未记录此字段的历史任务沿用满分规则。
    - `patience` (integer)，必填，范围 0 到 10
    - `protect` (boolean)，必填
    - `early` (boolean)，必填
  - `rounds` (array of `VerificationRound`)，必填
    - 每一项：
      - `total` (integer)，必填，最小 0
      - `initial` (integer)，必填，最小 0
      - `passed` (integer)，必填，最小 0
      - `regressed` (integer)，必填，最小 0
      - `protectedDrops` (integer)，最小 0 — 本轮各来源实验触发保护规则的用例数之和。
      - `improved` (integer)，必填，最小 0
      - `failedCaseIds` (array of string)
      - `summary` (string)，必填
      - `round` (integer)，必填，范围 1 到 10
      - `experiments` (array of `VerificationExperiment`)，必填
        - 每一项：
          - `total` (integer)，必填，最小 0
          - `initial` (integer)，必填，最小 0
          - `passed` (integer)，必填，最小 0
          - `regressed` (integer)，必填，最小 0
          - `protectedDrops` (integer)，最小 0 — 原来通过的评估器变为未通过，或原本达到阈值的分数下降的用例数。每个用例只计一次，可能与退化用例重叠。
          - `protectedCaseIds` (array of string) — 本实验中触发保护规则的用例编号。
          - `improved` (integer)，必填，最小 0
          - `failedCaseIds` (array of string)
          - `sourceExperimentId` (string)，必填，最小 1 个字符
          - `experimentId` (string)，必填，最小 1 个字符
  - `bestRound` (integer)，范围 1 到 10
  - `current` (object)
    - `round` (integer)，必填，范围 1 到 10
    - `ids` (array of string)，必填
  - `stop` (enum)，取值 `"limit"`、`"goal"`、`"stalled"`
- `id` (string)，必填，最小 1 个字符 — 候选记录编号，提交复测、确认、发布和放弃时作为 `recordId` 使用。
- `baseVersion` (integer)，必填，最小 0 — 候选所基于的 Skill 版本号（基线版本）。
- `candidateVersionLabel` (string)，必填 — 候选版本标签，由基线版本号和轮次组成，例如 `v3.1` 表示基于 v3 的第 1 轮候选。
- `createdAt` (string)，format date-time — 候选首次保存的时间。
- `status` (enum)，必填，取值 `"optimizing"`、`"pending_retest"`、`"retesting"`、`"retest_passed"`、`"retest_failed"`、`"manual_verified"`、`"retest_cancelled"`、`"published"`、`"abandoned"`、`"optimization_failed"`、`"optimization_cancelled"` — 候选状态：`optimizing` 正在生成候选稿；`pending_retest` 候选稿已生成，等待复测或确认；`retesting` 正在复测；`retest_passed`、`retest_failed` 复测已结束并通过或未通过；`retest_cancelled` 复测已取消；`manual_verified` 用户已确认自行验证通过；`published` 已发布为新版本；`abandoned` 已放弃；`optimization_failed`、`optimization_cancelled` 优化任务失败或已取消。
- `summary` (string)，必填 — 候选稿的变更摘要，说明本次优化修改的内容。
- `verification` (`DraftVerification`)
  - `restoredPaths` (array of string)，必填 — 生成候选稿时已恢复原内容的文件路径。
  - `missingReferences` (array of string)，必填 — 候选稿中引用但不存在的文件路径。
  - `blockingFindings` (integer)，必填，最小 0 — 候选稿中阻断发布的高风险问题数量。
- `sourceDiagnosisId` (string)，最小 1 个字符 — 生成此候选的诊断报告 ID。仅诊断来源的候选返回。
- `sourceExperimentId` (string)，可为 null — 来源实验的编号；诊断建议未关联实验时为 `null`。
- `retestExperimentId` (string)，可为 null — 复测实验的编号；尚未产生复测实验时为 `null`。
- `retest` (object) — 该候选最近一次已完成的复测结果。通过外部验证发布后仍可读取。
- `publishedVersion` (integer)，最小 0，可为 null — 候选发布后生成的 Skill 版本号；尚未发布时为 `null`。
- `verificationMode` (enum)，取值 `"manual"`、`"platform"` — 候选的验证方式：`manual` 表示由用户自行验证后确认，`platform` 表示由平台按来源实验复测。
- `manuallyVerifiedAt` (string)，format date-time — 用户确认自行验证通过的时间。
- `canConfirmManually` (boolean) — 当前是否允许用户确认自行验证通过；候选尚未产生复测结果时为 `true`。
- `canRetryVerification` (boolean) — 当前是否允许重新提交平台验证；复测任务下发失败时为 `true`。
- `hasRetestableSource` (boolean)，必填 — 是否存在可用于复测的来源实验；为 `false` 时只能下载候选稿自行验证。
- `diff` (array of object) — 候选稿相对基线版本的文件差异列表。
  - 每一项：
    - `path` (string)，必填，最小 1 个字符 — 发生变化的文件在 Skill 内的相对路径。
    - `before` (string)，可为 null — 基线版本中该文件的内容；文件为新增时为 `null`。
    - `after` (string)，可为 null — 候选稿中该文件的内容；文件被删除时为 `null`。
- `error` ([ApiError](../conventions.md#apierror错误对象))

## SourceFinding（诊断优化点对象）

```json
{
  "id": "finding-1",
  "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "title": "税费计算缺少跨境场景",
  "change": "在税费计算步骤中补充跨境订单的处理说明。",
  "category": "diagnosis",
  "caseIds": [
    "case-1"
  ],
  "diagnosisId": "diag-42",
  "findingIndex": 0,
  "traceIds": [
    "4bf92f3577b34da6a3ce929d0e0e4736"
  ],
  "basis": "3 条用例中有 2 条未计算关税。",
  "reviewedAt": "2026-05-12T09:10:00.000Z",
  "traceSource": "existing"
}
```

### 属性

- `experimentId` (string)，最小 1 个字符 — 优化点来源实验的编号；实验来源的优化点返回。
- `experimentName` (string) — 来源实验的名称。
- `diagnosisId` (string)，最小 1 个字符 — 优化点所在诊断报告的编号；诊断来源的优化点返回。
- `findingIndex` (integer)，最小 0 — 优化点对应诊断建议在报告中的序号，从 0 开始。
- `traceIds` (array of string) — 与该优化点关联的 Trace 编号列表。
- `basis` (string)，范围 1 到 1200 个字符 — 判定该优化点的依据，说明来源用例中观察到的现象。
- `reviewedAt` (string)，format date-time — 用户最近一次查看该优化点的时间。
- `traceSource` (enum)，取值 `"existing"`、`"generate"` — 故障诊断建议仅在已核实来源实验可复测时返回此字段。
- `id` (string)，必填，最小 1 个字符 — 优化点编号。
- `digest` (string)，必填，最小 1 个字符 — 优化点内容的摘要，用于识别同一优化点是否已变化。
- `title` (string)，必填，范围 1 到 180 个字符 — 优化点标题。
- `change` (string)，必填，范围 1 到 1200 个字符 — 建议对 Skill 做出的修改。
- `category` (enum)，必填，取值 `"business"`、`"process"`、`"exception"`、`"trigger"`、`"diagnosis"` — 优化点类别：`business` 表示业务规则，`process` 表示执行流程，`exception` 表示异常处理，`trigger` 表示触发条件，`diagnosis` 表示来自故障诊断建议。
- `caseIds` (array of string)，必填 — 支撑该优化点的用例编号列表。
- 满足以下任一条件：
  - 包含 `experimentId`，包含 `experimentName`
  - `category` 取值 `"business"`、`"process"`、`"exception"`、`"trigger"`
  - `caseIds` 最小 1 项，最小 1 项
  - 包含 `diagnosisId`，包含 `findingIndex`
  - `category` 取值 `"diagnosis"`

## RetestOutcome（复测结果对象）

```json
{
  "experimentId": "exp-9",
  "sourceScore": 75,
  "candidateScore": 100,
  "passed": true,
  "rulesRegressed": false,
  "blockingIssues": []
}
```

### 属性

- `experimentId` (string)，必填，可为 null — 复用仅存归档的评分时可以为空。
- `sourceScore` (number)，必填 — 基线版本在来源实验中的用例通过率，取值 0 到 100。
- `candidateScore` (number)，必填 — 推荐轮次的候选稿在来源实验中的用例通过率，取值 0 到 100。
- `rulesRegressed` (boolean) — 结构或安全规则得分是否下降。历史记录可能未保存。
- `blockingIssues` (array of object) — 本次候选复评仍存在的高风险问题。缺失表示没有历史明细。
  - 每一项：
    - `path` (string)，必填 — 问题所在文件在 Skill 内的相对路径。
    - `summary` (string)，必填 — 问题的描述。
- `passed` (boolean)，必填 — 是否存在满足推荐条件的轮次；为 `true` 表示候选稿相对基线版本有可推荐的改进。

## 端点

### 列出优化记录

`GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations`

按 Skill 的基线版本读取候选记录，或分页读取诊断优化点。指定 `diagnosisPoints=true` 时返回当前账号可见、已完成且证据关联到该 Skill 版本的诊断优化点；指定 `downloadCandidate` 时返回该候选的完整 ZIP；否则返回候选记录列表。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 仅限当前项目调用者的模拟候选。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，查询，必填，最小 0 — 候选所基于的 Skill 版本号（基线版本）。
- `diagnosisId` (string)，查询，范围 1 到 256 个字符 — 只读取当前调用者在所选基线版本上由该诊断生成的候选。
- `diagnosisPoints` (enum)，查询，取值 `true` — 仅返回当前账号可见、已完成且有证据关联到此 Skill 名称、版本和内容摘要的诊断优化点。不能同时指定 diagnosisId 或 downloadCandidate。
- `cursor` (string)，查询，范围 1 到 2048 个字符 — 仅在 diagnosisPoints=true 时使用，传入上一页的 nextCursor。每页按诊断记录筛选，points 为空时仍可能有下一页。
- `downloadCandidate` (string)，查询，范围 1 到 256 个字符 — 指定当前账号、Skill 和基线版本下的未关闭候选 ID 时返回完整 ZIP。不能同时指定 diagnosisId。下载不发布、不激活、不更改复测结果。

#### 返回

- `200` — 候选记录、诊断优化点或指定候选的完整压缩包
  - `Content-Type: application/zip`
  返回一个对象，字段如下：
    - 包含 `records`：
      - `records` (array of [Candidate](#candidate候选记录对象))，必填 — 候选记录列表，按创建时间倒序。
    - 或 包含 `points`：
      - `points` (array of object)，必填 — 诊断优化点列表，按诊断记录分组返回。
      - `nextCursor` (string)，范围 1 到 2048 个字符 — 下一页的游标，作为下一次请求的 `cursor` 参数；已是最后一页时省略。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-workbench/skills/order-routing/optimizations?version=3"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "records": [
    {
      "id": "skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb",
      "baseVersion": 3,
      "candidateVersionLabel": "v3.1",
      "status": "retest_passed",
      "summary": "补充跨境订单的税费计算说明，并修正仓库选择条件。",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "sourceDiagnosisId": "diag-42",
      "sourceExperimentId": "exp-7",
      "verificationMode": "platform",
      "canConfirmManually": false,
      "canRetryVerification": false,
      "hasRetestableSource": true,
      "retest": {
        "experimentId": "exp-9",
        "sourceScore": 75,
        "candidateScore": 100,
        "passed": true,
        "rulesRegressed": false,
        "blockingIssues": []
      },
      "diff": [
        {
          "path": "SKILL.md",
          "before": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
          "after": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。\n\n跨境订单须先计算关税再选择口岸仓。"
        }
      ]
    }
  ]
}
```

### 确认人工验证

`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/confirm-manual`

由用户确认已在目标环境自行验证当前候选。仅允许对尚未产生复测结果的候选确认；确认后候选状态变为 `manual_verified`，保留历史复测信息。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `recordId` (string)，路径，必填，最小 1 个字符 — 候选记录编号。
- 请求体（JSON，必填）：
  - `confirmed` (enum)，必填，取值 `true` — 确认标记，固定为 `true`，表示已在目标环境验证通过并同意将该候选视为已验证。

#### 返回

- `200` — 确认后的候选
  返回一个对象，字段如下：
    - `record` ([Candidate](#candidate候选记录对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-workbench/skills/order-routing/optimizations/skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb/confirm-manual"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "confirmed": true
  }'
```

响应：

```json
{
  "record": {
    "id": "skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb",
    "baseVersion": 3,
    "candidateVersionLabel": "v3.1",
    "status": "manual_verified",
    "summary": "补充跨境订单的税费计算说明，并修正仓库选择条件。",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "sourceDiagnosisId": "diag-42",
    "sourceExperimentId": "exp-7",
    "verificationMode": "platform",
    "canConfirmManually": false,
    "canRetryVerification": false,
    "hasRetestableSource": true,
    "retest": {
      "experimentId": "exp-9",
      "sourceScore": 75,
      "candidateScore": 100,
      "passed": true,
      "rulesRegressed": false,
      "blockingIssues": []
    },
    "diff": [
      {
        "path": "SKILL.md",
        "before": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
        "after": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。\n\n跨境订单须先计算关税再选择口岸仓。"
      }
    ],
    "manuallyVerifiedAt": "2026-05-12T09:10:00.000Z"
  }
}
```

### 复测候选

`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/retest`

使用来源实验的用例和评估器复测候选稿，返回基线版本与候选稿的通过率对比。请求体为空对象；没有可复测的来源实验时不能调用。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 仅限当前项目调用者的模拟候选。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `recordId` (string)，路径，必填，最小 1 个字符 — 候选记录编号。
- 请求体（JSON）：

#### 返回

- `200` — 复测结果与评分对比
  返回一个 [RetestOutcome](#retestoutcome复测结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-workbench/skills/order-routing/optimizations/skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb/retest"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{}'
```

响应：

```json
{
  "experimentId": "exp-9",
  "sourceScore": 75,
  "candidateScore": 100,
  "passed": true,
  "rulesRegressed": false,
  "blockingIssues": []
}
```

### 发布候选

`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/publish`

将候选稿发布为 Skill 的新版本。新版本处于等待外部验证状态，当前生效版本保持不变；在目标环境验证通过后再激活新版本。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 仅限当前项目调用者的模拟候选。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `recordId` (string)，路径，必填，最小 1 个字符 — 候选记录编号。
- 请求体（JSON，必填）：
  - `confirmed` (enum)，必填，取值 `true` — 确认标记，固定为 `true`，表示已核对候选稿并同意发布。
  - `verificationMode` (enum)，必填，取值 `"external"` — 验证方式，固定为 `external`，表示新版本发布后等待外部验证。
  - `activate` (enum)，必填，取值 `false` — 是否激活新版本，固定为 `false`，当前生效版本保持不变。

#### 返回

- `200` — 已发布，当前激活版本保持原版本
  返回一个对象：`version` (object)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-workbench/skills/order-routing/optimizations/skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb/publish"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "confirmed": true,
    "verificationMode": "external",
    "activate": false
  }'
```

响应：

```json
{
  "version": {
    "version": 4
  }
}
```

### 放弃候选

`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/abandon`

放弃当前候选并保留其历史快照，候选状态变为 `abandoned`。请求体为空对象。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 仅限当前项目调用者的模拟候选。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `recordId` (string)，路径，必填，最小 1 个字符 — 候选记录编号。
- 请求体（JSON）：

#### 返回

- `200` — 已放弃的候选记录
  返回一个对象，字段如下：
    - `record` ([Candidate](#candidate候选记录对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-workbench/skills/order-routing/optimizations/skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb/abandon"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{}'
```

响应：

```json
{
  "record": {
    "id": "skill-candidate-dda18a0e21ae47c53b4309434cbc02ae8bf764fa83a6defb",
    "baseVersion": 3,
    "candidateVersionLabel": "v3.1",
    "status": "abandoned",
    "summary": "补充跨境订单的税费计算说明，并修正仓库选择条件。",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "sourceDiagnosisId": "diag-42",
    "sourceExperimentId": "exp-7",
    "verificationMode": "platform",
    "canConfirmManually": false,
    "canRetryVerification": false,
    "hasRetestableSource": true,
    "retest": {
      "experimentId": "exp-9",
      "sourceScore": 75,
      "candidateScore": 100,
      "passed": true,
      "rulesRegressed": false,
      "blockingIssues": []
    },
    "diff": [
      {
        "path": "SKILL.md",
        "before": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。",
        "after": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。\n\n跨境订单须先计算关税再选择口岸仓。"
      }
    ]
  }
}
```
