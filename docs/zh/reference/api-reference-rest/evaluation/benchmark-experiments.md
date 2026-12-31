# Benchmark 实验结果

## BenchmarkReport（Benchmark 实验报告对象）

```json
{
  "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f",
  "status": "completed",
  "benchmark": {
    "key": "task-completion",
    "displayName": "OpenCode",
    "evaluatorKey": "task-completion"
  },
  "progress": {
    "total": 1,
    "completed": 0,
    "pending": 0,
    "coverageRate": 0
  },
  "outcomes": {
    "pass": 0,
    "warn": 0,
    "fail": 0,
    "unknown": 0
  },
  "metrics": {
    "primary": {
      "key": "task-completion",
      "value": 1,
      "denominator": 0
    },
    "averageScore": {
      "value": 1,
      "count": 1
    }
  },
  "cases": [
    {
      "caseId": "case-1",
      "externalCaseId": "case-1001",
      "runStatus": "pending",
      "outcome": "pass",
      "score": 85.5,
      "summary": "执行成功，路由结果正确。",
      "primaryMetric": {
        "key": "task-completion",
        "value": 1
      },
      "nativeMetrics": {},
      "execution": {
        "runId": "run-1",
        "submissionSource": "device",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
      },
      "submissions": [
        {
          "artifactId": "artifact-1",
          "name": "订单路由评测",
          "mediaType": "application/json",
          "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "sizeBytes": 0,
          "kind": "ideal_output"
        }
      ],
      "evaluation": {
        "evaluationId": "eval-1",
        "status": "completed"
      },
      "evidenceArtifacts": [
        {
          "artifactId": "artifact-1",
          "name": "订单路由评测",
          "mediaType": "application/json",
          "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "sizeBytes": 0,
          "kind": "ideal_output"
        }
      ],
      "failure": {
        "code": "INTERNAL_ERROR",
        "message": "服务暂时不可用。"
      }
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1
  }
}
```

### 属性

- `experimentId` (string)，必填，范围 1 到 256 个字符 — 实验编号。
- `status` (string)，必填 — 实验状态。
- `benchmark` (object)，必填 — Benchmark 基本信息。
  - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
  - `displayName` (string)，必填 — 显示名称。
  - `evaluatorKey` (string)，必填，范围 1 到 256 个字符 — 评估器标识。
  - `presentation` (object) — 报告的展示配置；没有时为 `null`。
- `progress` (object)，必填 — 用例执行进度。
  - `total` (integer)，必填，最小 0 — 总数。
  - `completed` (integer)，必填，最小 0 — 已完成的用例数。
  - `pending` (integer)，必填，最小 0 — 待完成的用例数。
  - `coverageRate` (number)，必填，范围 0 到 100 — 覆盖率百分数，范围 0 至 100。
- `outcomes` (object)，必填 — 按结论统计的用例数。
  - `pass` (integer)，必填，最小 0 — 结论为通过的用例数。
  - `warn` (integer)，必填，最小 0 — 结论为警告的用例数。
  - `fail` (integer)，必填，最小 0 — 结论为失败的用例数。
  - `unknown` (integer)，必填，最小 0 — 结论未知的用例数。
- `metrics` (object)，必填 — 汇总指标。
  - `primary` (object)，必填，可为 null — 主要指标的聚合值；无法计算时为 `null`。
    - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
    - `value` (number)，必填，可为 null — 取值。
    - `numerator` (integer)，最小 0 — 分子。
    - `denominator` (integer)，必填，最小 0 — 分母。
  - `averageScore` (object)，必填 — 平均分。
    - `value` (number)，必填，可为 null — 平均分；没有已评分用例时为 `null`。
    - `count` (integer)，必填，最小 0 — 参与平均的用例数。
- `cases` (array of `BenchmarkCaseResult`)，必填 — 用例结果列表。
  - 每一项：
    - `caseId` (string)，必填，范围 1 到 256 个字符 — 用例编号。
    - `datasetCaseId` (string)，范围 1 到 256 个字符
    - `externalCaseId` (string)，必填，可为 null — Benchmark 数据集中该用例的原始编号。
    - `instruction` (string) — 冻结的实验清单中该用例的任务指令。
    - `cancelledFrom` (string) — 取消前最后的用例状态；不可用时省略。
    - `trialStarted` (boolean) — 设备是否已报告该 Trial 开始；旧版客户端省略此字段。
    - `additionalEvaluation` (object) — 官方校验之后执行的 Harbor 评估器，官方结果以 `runStatus` 为准；不含仅生成 Trace 的后台工作。
      - `state` (enum)，必填，取值 `"pending"`、`"completed"`、`"cancelled"` — 状态。
      - `resultCount` (integer)，必填，最小 0 — 已记录的附加结果数量，含未评分结果。
    - `scoringStartedAt` (integer) — 设备校验器开始时间，Unix 毫秒时间戳；不早于 Trial 开始或服务端确认时间。
    - `agentIssue` (enum)，取值 `"tool_timeout"`、`"interrupted"` — 与已验证评分一同记录的 Agent 中断信息。
    - `timing` (object) — 用例的时间戳，Unix 毫秒时间戳；`startedAt` 取设备 Trial 开始时间（可用时），并以服务端确认和接收时间为界。
      - `startedAt` (integer)，必填 — 开始时间。
      - `stageStartedAt` (integer)，必填 — 当前阶段的开始时间。
      - `finishedAt` (integer) — 结束时间。
    - `traceStatus` (enum)，取值 `"awaiting_jiuwen"`、`"queued"`、`"missing_key"`、`"missing_atif"`、`"missing_trace"`、`"conversion_failed"`、`"upload_failed"` — Trace 归档状态。
    - `canRerun` (boolean) — 是否可以重新运行。
    - `skillGroup` (enum)，取值 `"control"`、`"skill"` — 用例所属分组：`control` 为对照组，`skill` 为 Skill 组。
    - `canDelete` (boolean) — 当前用户是否可以删除。
    - `canRetryEvaluation` (boolean) — 是否可以重新评估。
    - `reliability` (object)，可为 null — 可靠性评估结果。
      - `condition` (string)，必填 — 故障条件名称。
      - `class` (string)，必填，可为 null
      - `repeat` (integer)，必填，最小 1 — 重复序号，从 1 开始。
      - `evidence` (object)，必填 — 评分依据。
    - `metricDefinitions` (object) — 指标定义，键为指标名。
    - `runStatus` (enum)，必填，取值 `"pending"`、`"dispatching"`、`"dispatch_unknown"`、`"running_agent"`、`"collecting"`、`"uploading"`、`"cleaning"`、`"submitted"`、`"evaluated"`、`"evaluation_failed"`、`"submission_invalid"`、`"execution_failed"`、`"dispatch_failed"`、`"blocked"`、`"cancelled"` — 用例的运行状态。
    - `outcome` (enum)，必填，取值 `"pass"`、`"warn"`、`"fail"`、`"unknown"`、`null`，可为 null — 用例结论。
    - `score` (number)，必填，可为 null — 得分。
    - `summary` (string)，必填，可为 null — 摘要。
    - `primaryMetric` (object)，必填，可为 null — 主要指标。
      - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
      - `value` (number 或 boolean)，必填 — 取值。
    - `nativeMetrics` (任意)，必填 — 任意 JSON 值，包括对象、数组、标量或 null。
    - `execution` (object)，必填 — 用例对应的执行信息。
      - `runId` (string)，必填，范围 1 到 256 个字符 — 运行编号。
      - `submissionSource` (string)，必填，可为 null — 提交来源；没有时为 `null`。
      - `traceId` (string)，必填，可为 null — Trace 编号。
    - `submissions` (array of `BenchmarkArtifact`)，必填 — 提交的制品列表。
      - 每一项：
        - `artifactId` (string)，必填，范围 1 到 256 个字符 — 制品编号。
        - `name` (string)，必填 — 名称。
        - `mediaType` (string)，必填 — 媒体类型。
        - `sha256` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容的 SHA-256 摘要。
        - `sizeBytes` (integer)，必填，最小 0 — 文件大小，单位为字节。
        - `kind` (string) — 制品类别。
        - `evidenceSource` (string)，可为 null — 证据来源；没有时为 `null`。
    - `evaluation` (object)，必填，可为 null — 评估信息；没有评估时为 `null`。
      - `evaluationId` (string)，必填，范围 1 到 256 个字符
      - `status` (string)，必填 — 状态。
    - `evidenceArtifacts` (array of `BenchmarkArtifact`)，必填 — 证据制品列表。
      - 每一项：
        - `artifactId` (string)，必填，范围 1 到 256 个字符 — 制品编号。
        - `name` (string)，必填 — 名称。
        - `mediaType` (string)，必填 — 媒体类型。
        - `sha256` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容的 SHA-256 摘要。
        - `sizeBytes` (integer)，必填，最小 0 — 文件大小，单位为字节。
        - `kind` (string) — 制品类别。
        - `evidenceSource` (string)，可为 null — 证据来源；没有时为 `null`。
    - `failure` (object)，必填，可为 null — 失败原因。
      - `code` (string)，必填，范围 1 到 256 个字符 — 错误码。
      - `message` (string)，必填，可为 null — 说明信息。
- `agentSkill` (`BenchmarkSkillSummary`) — 参与评测的 Agent Skill。
  - `name` (string)，必填 — 名称。
  - `version` (integer)，必填 — 版本号。
  - `contentSha256` (string)，匹配 `^[0-9a-f]{64}$` — SKILL.md 的 SHA-256
  - `groups` (array of object)，必填
    - 每一项：
      - `group` (enum)，必填，取值 `"skill"`、`"control"` — 所属参数分组的标识。
      - `snapshot` (object)，可为 null — 该组固定的版本，null 表示不加载。旧计划省略此字段并沿用顶层版本。
        - `version` (integer)，必填 — 版本号。
        - `contentSha256` (string)，必填，匹配 `^[0-9a-f]{64}$` — 正文的 SHA-256 摘要。
      - `scored` (integer)，必填，最小 0
      - `mean` (number)，必填，可为 null
  - `pairs` (integer)，必填，最小 0
  - `delta` (number)，必填，可为 null — 同题两组均有分数时，实验组减对照组的平均分差。
- `reliability` (object) — 可靠性评估结果。
- `pagination` (object)，必填 — 分页信息。
  - `page` (integer)，必填，最小 1 — 页码，从 1 开始。
  - `pageSize` (integer)，必填，范围 1 到 100 — 每页条数。
  - `total` (integer)，必填，最小 0 — 总数。

## 端点

### 查询 Benchmark 实验汇总和用例结果

`GET /v1/projects/{projectId}/evaluation/benchmark/experiments/{experimentId}`

查询 Benchmark 实验汇总和用例结果。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，范围 1 到 256 个字符 — 实验编号。
- `page` (integer)，查询，范围 1 到 1000000，默认 `1` — 页码，从 1 开始。
- `pageSize` (integer)，查询，范围 1 到 100，默认 `20` — 每页条数。
- `status` (enum)，查询，取值 `"pending"`、`"dispatching"`、`"dispatch_unknown"`、`"running_agent"`、`"collecting"`、`"uploading"`、`"cleaning"`、`"submitted"`、`"evaluated"`、`"evaluation_failed"`、`"submission_invalid"`、`"execution_failed"`、`"dispatch_failed"`、`"blocked"`、`"cancelled"` — 按用例状态筛选。
- `verdict` (enum)，查询，取值 `"pass"`、`"warn"`、`"fail"`、`"unknown"` — 按用例结论筛选。
- `caseId` (string)，查询，范围 1 到 256 个字符 — 用例编号。
- `condition` (string)，查询，范围 1 到 256 个字符 — 按故障条件筛选。
- `class` (string)，查询，范围 1 到 256 个字符 — 按故障类别筛选。

#### 返回

- `200` — 成功
  返回一个 [BenchmarkReport](#benchmarkreportbenchmark-实验报告对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/benchmark/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f?page=1&pageSize=20&status=running_agent&verdict=pass&caseId=case-1&condition=tool_timeout&class=tool_failure"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f",
  "status": "completed",
  "benchmark": {
    "key": "task-completion",
    "displayName": "OpenCode",
    "evaluatorKey": "task-completion"
  },
  "progress": {
    "total": 1,
    "completed": 0,
    "pending": 0,
    "coverageRate": 0
  },
  "outcomes": {
    "pass": 0,
    "warn": 0,
    "fail": 0,
    "unknown": 0
  },
  "metrics": {
    "primary": {
      "key": "task-completion",
      "value": 1,
      "denominator": 0
    },
    "averageScore": {
      "value": 1,
      "count": 1
    }
  },
  "cases": [
    {
      "caseId": "case-1",
      "externalCaseId": "case-1001",
      "runStatus": "pending",
      "outcome": "pass",
      "score": 85.5,
      "summary": "执行成功，路由结果正确。",
      "primaryMetric": {
        "key": "task-completion",
        "value": 1
      },
      "nativeMetrics": {},
      "execution": {
        "runId": "run-1",
        "submissionSource": "device",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
      },
      "submissions": [
        {
          "artifactId": "artifact-1",
          "name": "订单路由评测",
          "mediaType": "application/json",
          "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "sizeBytes": 0,
          "kind": "ideal_output"
        }
      ],
      "evaluation": {
        "evaluationId": "eval-1",
        "status": "completed"
      },
      "evidenceArtifacts": [
        {
          "artifactId": "artifact-1",
          "name": "订单路由评测",
          "mediaType": "application/json",
          "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "sizeBytes": 0,
          "kind": "ideal_output"
        }
      ],
      "failure": {
        "code": "INTERNAL_ERROR",
        "message": "服务暂时不可用。"
      }
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 1,
    "total": 1
  }
}
```
