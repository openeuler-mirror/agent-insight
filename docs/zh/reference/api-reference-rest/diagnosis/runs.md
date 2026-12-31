# 诊断任务

所有来源的诊断任务共用同一套协议：受理时冻结证据和分析器版本，后台执行，通过任务详情读取阶段进度、制品和最终报告。按编号读取的任务对象对所有来源返回同一结构。

## DiagnosisRun（诊断任务对象）

```json
{
  "id": "diag-42",
  "state": "completed",
  "createdAt": "2026-12-29T03:21:07.000Z",
  "analyzer": {
    "key": "trace-anomaly",
    "version": "1.0.0"
  },
  "evidence": [
    {
      "artifact": {
        "id": "artifact-9f2c",
        "revision": "r3",
        "digest": "sha256:5f2c8a1d0b7e4c3a9d6f1e2b8c7d0a5f4e3b2c1d0f9e8a7b6c5d4e3f2a1b0c9d"
      },
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
      "kind": "trace",
      "role": "primary"
    }
  ],
  "skills": [
    {
      "name": "order-lookup",
      "version": 3,
      "digest": "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
    }
  ],
  "findings": [
    {
      "code": "TOOL_CALL_TIMEOUT",
      "explanation": "查询订单的工具调用超过 30 秒未返回。",
      "correctionGuidance": "为工具调用设置超时，并在超时后重试。",
      "skill": {
        "name": "order-lookup",
        "version": 3
      },
      "evidence": []
    }
  ],
  "report": {
    "id": "artifact-a71e",
    "revision": "r1",
    "digest": "sha256:0d4e6f8a9b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
    "sizeBytes": 2048
  },
  "source": {
    "type": "execution",
    "id": "execution-1"
  },
  "contexts": [],
  "protocol": {
    "version": 1,
    "binding": {
      "descriptor": {
        "protocolVersion": 1,
        "ref": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "digest": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b",
        "title": {
          "zh": "执行异常分析",
          "en": "Execution anomaly analysis"
        },
        "requiredEvidence": [
          "trace"
        ],
        "requiresModel": true,
        "optionsSchema": {
          "type": "object"
        },
        "report": {
          "type": "trace-anomaly-report",
          "version": "1",
          "renderer": "markdown"
        }
      },
      "modelKey": "default"
    },
    "input": {
      "executionId": "execution-1",
      "options": {
        "anchors": []
      }
    },
    "stages": [
      {
        "id": "prepare",
        "title": "准备证据",
        "state": "completed",
        "updatedAt": "2026-12-29T03:21:09.000Z"
      }
    ],
    "events": [
      {
        "seq": 1,
        "at": "2026-12-29T03:21:08.000Z",
        "runId": "diag-42",
        "requestId": "req-1",
        "analyzer": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "type": "stage",
        "stageId": "prepare",
        "message": "开始准备证据"
      }
    ],
    "artifacts": {
      "progress": {
        "artifact": {
          "id": "artifact-77ab",
          "revision": "r1",
          "digest": "sha256:7a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b"
        },
        "visibility": "progress"
      }
    },
    "result": {
      "summary": "发现 1 处工具调用超时。",
      "findings": [],
      "report": {
        "type": "trace-anomaly-report",
        "version": "1",
        "renderer": "markdown",
        "sections": [
          {
            "type": "markdown",
            "title": "结论",
            "content": "查询订单的工具调用超时。"
          }
        ]
      }
    }
  },
  "canResumeRootCause": false,
  "capabilities": {
    "skillOptimization": {
      "available": false,
      "eligibleFindings": [],
      "reason": "skill-unrecorded"
    }
  }
}
```

### 属性

- `canResumeRootCause` (boolean) — 为 `true` 时可调用“继续根因诊断”接口（`POST .../runs/{diagnosisId}/resume`）。
- `resumedFromRunId` (string) — 本任务续接自哪个任务。
- `id` (string)，必填，最小 1 个字符 — 诊断编号。
- `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"`、`"stopping"`、`"cancelled"` — 任务状态。
- `report` ([Asset](common.md#asset制品引用对象)) — 最终报告所在的产物，任务完成后存在。
- `analyzer` ([AnalyzerRef](common.md#analyzerref分析器引用对象)) — 具体分析器及版本。提交时省略则按该用例的默认配置解析，新报告记录实际使用的版本。
- `evidence` (array of [Evidence](common.md#evidence证据对象)) — 提交时记录的输入证据。
- `createdAt` (string)，format date-time — 后台用例诊断任务的实际入队时间。
- `skills` (array of [SkillBaseline](common.md#skillbaselineskill-基线对象)) — 诊断涉及的 Skill 版本。
- `findings` (array of object) — 用于页面展示的诊断发现。完整报告仍由 report 指向。
  - 每一项：
    - `code` (string)，必填，最小 1 个字符 — 发现的类别码。
    - `correctionGuidance` (string) — 可跨用例汇总的修改建议，完整证据保留在诊断报告中。
    - `explanation` (string)，必填，最小 1 个字符 — 发现的说明。
    - `skill` ([SkillBaseline](common.md#skillbaselineskill-基线对象)) — 关联的 Skill 版本。
    - `evidence` (array of [Evidence](common.md#evidence证据对象))，必填 — 支持该发现的证据。
- `failure` ([ApiError](../conventions.md#apierror错误对象)) — 任务失败时的错误信息。
- `protocol` ([DiagnosisRunProtocol](#diagnosisrunprotocol运行协议对象)) — 执行过程的协议数据，见 [`DiagnosisRunProtocol`](#diagnosisrunprotocol运行协议对象) 对象。
- `source` ([DiagnosisSourceRef](common.md#diagnosissourceref来源引用对象)) — 创建该任务的来源记录。
- `contexts` (array of [DiagnosisContextSnapshot](common.md#diagnosiscontextsnapshot上下文快照对象))，最大 16 项 — 受理时冻结的来源上下文，最多 16 个。
- `capabilities` (object) — 基于当前结果可执行的操作。
  - `skillOptimization` (object)，必填 — 能否发起 Skill 优化。
    - `available` (boolean)，必填 — 是否可用。
    - `eligibleFindings` (array of integer)，必填 — 可以用于优化的 `findings` 下标。
    - `reason` (enum)，取值 `"run-incomplete"`、`"skill-unrecorded"`、`"findings-unlinked"` — 不可用的原因。
  - `skillVerification` (object) — 存在时表示可对指定执行进行 Skills 步骤核验，`executionId` 为目标执行编号。
    - `executionId` (string)，必填，最小 1 个字符 — 可执行 Skills 步骤核验的目标执行编号。

## DiagnosisRunProtocol（运行协议对象）

```json
{
  "version": 1,
  "binding": {
    "descriptor": {
      "protocolVersion": 1,
      "ref": {
        "key": "trace-anomaly",
        "version": "1.0.0"
      },
      "digest": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b",
      "title": {
        "zh": "执行异常分析",
        "en": "Execution anomaly analysis"
      },
      "requiredEvidence": [
        "trace"
      ],
      "requiresModel": true,
      "optionsSchema": {
        "type": "object"
      },
      "report": {
        "type": "trace-anomaly-report",
        "version": "1",
        "renderer": "markdown"
      }
    },
    "modelKey": "default"
  },
  "input": {
    "executionId": "execution-1",
    "options": {
      "anchors": []
    }
  },
  "stages": [
    {
      "id": "prepare",
      "title": "准备证据",
      "state": "completed",
      "updatedAt": "2026-12-29T03:21:09.000Z"
    }
  ],
  "events": [
    {
      "seq": 1,
      "at": "2026-12-29T03:21:08.000Z",
      "runId": "diag-42",
      "requestId": "req-1",
      "analyzer": {
        "key": "trace-anomaly",
        "version": "1.0.0"
      },
      "type": "stage",
      "stageId": "prepare",
      "message": "开始准备证据"
    }
  ],
  "artifacts": {
    "progress": {
      "artifact": {
        "id": "artifact-77ab",
        "revision": "r1",
        "digest": "sha256:7a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b"
      },
      "visibility": "progress"
    }
  },
  "result": {
    "summary": "发现 1 处工具调用超时。",
    "findings": [],
    "report": {
      "type": "trace-anomaly-report",
      "version": "1",
      "renderer": "markdown",
      "sections": [
        {
          "type": "markdown",
          "title": "结论",
          "content": "查询订单的工具调用超时。"
        }
      ]
    }
  }
}
```

### 属性

- `version` (常量 `1`)，必填 — 协议版本，当前为 `1`。
- `binding` (object)，必填 — 分析器和模型的绑定。
  - `descriptor` (`DiagnosisPluginDescriptor`)，必填 — 分析器描述符。
    - `protocolVersion` (常量 `1`)，必填 — 插件协议版本，当前为 `1`。
    - `ref` ([AnalyzerRef](common.md#analyzerref分析器引用对象))，必填 — 分析器键和版本。
    - `digest` (string)，必填，匹配 `^[a-f0-9]{64}$` — 分析器包的摘要，64 位十六进制。
    - `title` (object)，必填 — 分析器标题，`zh` 和 `en` 两个字符串字段。
      - `zh` (string)，必填
      - `en` (string)，必填
    - `requiredEvidence` (array of string)，必填 — 必需的证据类型。
    - `requiresModel` (boolean)，必填 — 是否依赖模型。
    - `optionsSchema` (object)，必填 — `options` 的 JSON Schema 子集，格式见 `design/diagnosis/plugin-protocol.md`。
    - `report` (`DiagnosisReportIdentity`)，必填 — 报告的结构标识，包含 `type`、`version` 和 `renderer`。
      - `type` (string)，必填
      - `version` (string)，必填
      - `renderer` (string)，必填
  - `modelKey` (string) — 绑定的模型键，不包含凭据。
- `input` (object)，必填 — 受理时的输入。
  - `executionId` (string) — 执行编号。
  - `options` (`DiagnosisOptions`)，必填 — 传递至分析器的选项。
- `stages` (array of `DiagnosisStage`)，必填 — 阶段列表。
  - 每一项：
    - `id` (string)，必填 — 阶段标识。
    - `title` (string)，必填 — 阶段名称。
    - `state` (enum)，必填，取值 `"running"`、`"completed"`、`"failed"`、`"skipped"` — `running`、`completed`、`failed` 或 `skipped`。
    - `updatedAt` (string)，必填，format date-time — 最近更新时间。
    - `details` (`DiagnosisOptions`) — 阶段的附加数据。
- `events` (array of `DiagnosisProgressEvent`)，必填 — 按顺序记录的进度事件。
  - 每一项：
    - `seq` (integer)，必填 — 序号。
    - `at` (string)，必填，format date-time — 发生时间。
    - `runId` (string)，必填 — 所属任务。
    - `requestId` (string)，必填 — 产生该事件的执行请求。
    - `analyzer` ([AnalyzerRef](common.md#analyzerref分析器引用对象))，必填 — 分析器及版本。
    - `type` (enum)，必填，取值 `"stage"`、`"activity"`、`"artifact"` — `stage`、`activity` 或 `artifact`。
    - `stageId` (string)，必填 — 所属阶段。
    - `message` (string)，必填 — 事件说明。
    - `details` (`DiagnosisOptions`) — 附加数据。
- `artifacts` (object，值为 object)，必填 — 任务发布的制品，键为 `artifactKey`。
  - 每一项：
    - `artifact` ([Asset](common.md#asset制品引用对象))，必填 — 制品位置。
    - `visibility` (enum)，必填，取值 `"progress"`、`"final"` — `progress` 表示执行中可读，`final` 表示任务完成后才可读。
    - `schema` (`DiagnosisSchemaRef`) — 制品的数据结构标识。
      - `type` (string)，必填 — 数据结构类型。
      - `version` (string)，必填 — 数据结构版本。
- `result` (`DiagnosisPluginResult`) — 分析器的最终结果，任务完成后存在。
  - `summary` (string)，必填 — 结果摘要。
  - `findings` (array of object)，必填 — 分析器输出的发现。
  - `skills` (array of object) — 分析器输出的 Skill 信息。
  - `report` (object)，必填 — 最终报告。
    - `type` (string)，必填 — 报告的类型、版本和渲染方式。
    - `version` (string)，必填 — 报告的类型、版本和渲染方式。
    - `renderer` (string)，必填 — 报告的类型、版本和渲染方式。
    - `sections` (array of `DiagnosisReportSection`)，必填 — 报告段落。`type` 为 `markdown` 时包含 `title` 和 `content`；为 `table` 时包含 `title`、`columns` 和 `rows`；为 `metrics` 时包含 `title` 和由 `label`、`value` 组成的 `values`；为 `evidence` 时包含 `title` 和 `references`。
    - `payload` (`DiagnosisOptions`) — 报告的结构化数据。

## 端点

### 创建诊断任务

`POST /v1/projects/{projectId}/diagnosis/runs`

固定已授权证据，解析并记录分析器版本，持久受理后返回诊断编号。创建类操作要求提供 Idempotency-Key；相同键与相同参数重放返回已受理的结果，相同键但参数不同返回 409。

联调模式：DIAGNOSIS_WORKSPACE_MOCK=1；从已知样例执行创建诊断运行。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，由可见字符组成，范围 1 到 256 个字符 — 幂等键，1 到 256 个可见字符。
- 请求体（JSON，必填）：
  - `evidence` (array of [Evidence](common.md#evidence证据对象)) — 输入证据，提供时至少 1 项。见 [`Evidence`](common.md#evidence证据对象) 对象。
  - `analyzer` ([AnalyzerRef](common.md#analyzerref分析器引用对象)) — 具体分析器及版本。提交时省略则按该用例的默认配置解析，新报告记录实际使用的版本。
  - `protocolVersion` (常量 `1`) — 协议版本，当前固定为 `1`。
  - `executionId` (string)，范围 1 到 256 个字符 — 执行编号，1 到 256 个字符。与 `evidence` 至少提供一个。
  - `options` (`DiagnosisOptions`) — 传递至分析器的选项，结构由分析器的 `optionsSchema` 定义。
  - 满足以下任一条件：
    - 包含 `executionId`
    - 包含 `evidence`（最小 1 项）

#### 返回

- `202` — 成功
  返回一个对象：`id` (string)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 字段或契约无效
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `429` — 限流
  - `503` — 暂不可受理

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/runs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: d2143496-5e0c-5b05-1375-1eebddf0e1b6"
  -d '{
    "protocolVersion": 1,
    "executionId": "execution-1",
    "options": {
      "anchors": []
    }
  }'
```

响应：

```json
{
  "id": "diag-42"
}
```

### 列出诊断任务

`GET /v1/projects/{projectId}/diagnosis/runs`

按可信项目、工作区、调用者、已登记分析器和 executionId 查询所有来源的统一协议任务，在数据库内过滤后分页返回。可通过 limit 与 cursor 逐页读取，每条任务包含来源关联、状态和版本化上下文。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `executionId` (string)，查询，最小 1 个字符 — 只返回该执行的任务。
- `limit` (integer)，查询，范围 1 到 100，默认 `100` — 每页数量，1 到 100，默认 100。
- `cursor` (string)，查询，最大 2048 个字符 — 服务端返回的不透明游标，仅用于相同 executionId 筛选。

#### 返回

- `200` — 成功
  返回一个对象：`items` (array of [DiagnosisRun](#diagnosisrun诊断任务对象))，`nextCursor` (string)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/runs"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "diag-42",
      "state": "completed",
      "analyzer": {
        "key": "trace-anomaly",
        "version": "1.0.0"
      },
      "source": {
        "type": "execution",
        "id": "execution-1"
      }
    }
  ]
}
```

### 批量删除诊断任务

`DELETE /v1/projects/{projectId}/diagnosis/runs`

同一事务校验整批权限和终态并删除独立诊断任务；实验关联记录按来源保留，返回 DIAGNOSIS_SOURCE_RECORD_RETAINED (409)。保留创建回执，已删除任务同键重放返回 404。原 Trace 与不可变制品保留。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- 请求体（JSON，必填）：
  - `ids` (array of string)，必填，范围 1 到 100 项 — 要删除的任务编号，1 到 100 项。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `deletedIds` (array of string)，必填 — 已删除的任务编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/diagnosis/runs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "ids": [
      "diag-42",
      "diag-43"
    ]
  }'
```

响应：

```json
{
  "deletedIds": [
    "diag-42"
  ]
}
```

### 检索诊断任务

`GET /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}`

按诊断编号读取统一协议的任务详情，适用于直接提交、实验用例和 Agent 调试报告等所有来源。返回内容包括来源关联、版本化上下文、阶段事件、制品引用、阶段进度与最终报告。

联调模式：DIAGNOSIS_WORKSPACE_MOCK=1；仅读取本模块创建的模拟运行。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `diagnosisId` (string)，路径，必填，最小 1 个字符 — 诊断编号。

#### 返回

- `200` — 成功
  返回一个 [DiagnosisRun](#diagnosisrun诊断任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/runs/diag-42"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "id": "diag-42",
  "state": "completed",
  "createdAt": "2026-12-29T03:21:07.000Z",
  "analyzer": {
    "key": "trace-anomaly",
    "version": "1.0.0"
  },
  "evidence": [
    {
      "artifact": {
        "id": "artifact-9f2c",
        "revision": "r3",
        "digest": "sha256:5f2c8a1d0b7e4c3a9d6f1e2b8c7d0a5f4e3b2c1d0f9e8a7b6c5d4e3f2a1b0c9d"
      },
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
      "kind": "trace",
      "role": "primary"
    }
  ],
  "skills": [
    {
      "name": "order-lookup",
      "version": 3,
      "digest": "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
    }
  ],
  "findings": [
    {
      "code": "TOOL_CALL_TIMEOUT",
      "explanation": "查询订单的工具调用超过 30 秒未返回。",
      "correctionGuidance": "为工具调用设置超时，并在超时后重试。",
      "skill": {
        "name": "order-lookup",
        "version": 3
      },
      "evidence": []
    }
  ],
  "report": {
    "id": "artifact-a71e",
    "revision": "r1",
    "digest": "sha256:0d4e6f8a9b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
    "sizeBytes": 2048
  },
  "source": {
    "type": "execution",
    "id": "execution-1"
  },
  "contexts": [],
  "protocol": {
    "version": 1,
    "binding": {
      "descriptor": {
        "protocolVersion": 1,
        "ref": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "digest": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b",
        "title": {
          "zh": "执行异常分析",
          "en": "Execution anomaly analysis"
        },
        "requiredEvidence": [
          "trace"
        ],
        "requiresModel": true,
        "optionsSchema": {
          "type": "object"
        },
        "report": {
          "type": "trace-anomaly-report",
          "version": "1",
          "renderer": "markdown"
        }
      },
      "modelKey": "default"
    },
    "input": {
      "executionId": "execution-1",
      "options": {
        "anchors": []
      }
    },
    "stages": [
      {
        "id": "prepare",
        "title": "准备证据",
        "state": "completed",
        "updatedAt": "2026-12-29T03:21:09.000Z"
      }
    ],
    "events": [
      {
        "seq": 1,
        "at": "2026-12-29T03:21:08.000Z",
        "runId": "diag-42",
        "requestId": "req-1",
        "analyzer": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "type": "stage",
        "stageId": "prepare",
        "message": "开始准备证据"
      }
    ],
    "artifacts": {
      "progress": {
        "artifact": {
          "id": "artifact-77ab",
          "revision": "r1",
          "digest": "sha256:7a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b"
        },
        "visibility": "progress"
      }
    },
    "result": {
      "summary": "发现 1 处工具调用超时。",
      "findings": [],
      "report": {
        "type": "trace-anomaly-report",
        "version": "1",
        "renderer": "markdown",
        "sections": [
          {
            "type": "markdown",
            "title": "结论",
            "content": "查询订单的工具调用超时。"
          }
        ]
      }
    }
  },
  "canResumeRootCause": false,
  "capabilities": {
    "skillOptimization": {
      "available": false,
      "eligibleFindings": [],
      "reason": "skill-unrecorded"
    }
  }
}
```

### 继续根因诊断

`POST /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}/resume`

在当前账号和项目范围内读取失败或已取消任务的已发布异常分析，使用原冻结证据创建新的根因诊断任务。受理后返回新任务的编号，其 resumedFromRunId 指向原任务。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `diagnosisId` (string)，路径，必填，最小 1 个字符 — 原任务编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 256 个字符 — 幂等键，1 到 256 个字符。

#### 返回

- `202` — 已创建续接任务
  返回一个对象，字段如下：
    - `id` (string)，必填 — 新任务的编号，新任务的 `resumedFromRunId` 指向原任务。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/runs/diag-42/resume"
  -H "Authorization: Bearer <项目令牌>"
  -H "Idempotency-Key: fbab2d8e-0d67-d614-dc01-320d1c7a313e"
```

响应：

```json
{
  "id": "diag-44"
}
```

### 停止诊断任务

`POST /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}/stop`

持久请求取消当前协议或 Case 任务，取消结果通过任务详情确认终态。旧版独立任务与已移除方案返回 404。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `diagnosisId` (string)，路径，必填，最小 1 个字符 — 诊断编号。

#### 返回

- `200` — 成功
  返回一个 [DiagnosisRun](#diagnosisrun诊断任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/runs/diag-42/stop"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "id": "diag-42",
  "state": "completed",
  "createdAt": "2026-12-29T03:21:07.000Z",
  "analyzer": {
    "key": "trace-anomaly",
    "version": "1.0.0"
  },
  "evidence": [
    {
      "artifact": {
        "id": "artifact-9f2c",
        "revision": "r3",
        "digest": "sha256:5f2c8a1d0b7e4c3a9d6f1e2b8c7d0a5f4e3b2c1d0f9e8a7b6c5d4e3f2a1b0c9d"
      },
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
      "kind": "trace",
      "role": "primary"
    }
  ],
  "skills": [
    {
      "name": "order-lookup",
      "version": 3,
      "digest": "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
    }
  ],
  "findings": [
    {
      "code": "TOOL_CALL_TIMEOUT",
      "explanation": "查询订单的工具调用超过 30 秒未返回。",
      "correctionGuidance": "为工具调用设置超时，并在超时后重试。",
      "skill": {
        "name": "order-lookup",
        "version": 3
      },
      "evidence": []
    }
  ],
  "report": {
    "id": "artifact-a71e",
    "revision": "r1",
    "digest": "sha256:0d4e6f8a9b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
    "sizeBytes": 2048
  },
  "source": {
    "type": "execution",
    "id": "execution-1"
  },
  "contexts": [],
  "protocol": {
    "version": 1,
    "binding": {
      "descriptor": {
        "protocolVersion": 1,
        "ref": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "digest": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b",
        "title": {
          "zh": "执行异常分析",
          "en": "Execution anomaly analysis"
        },
        "requiredEvidence": [
          "trace"
        ],
        "requiresModel": true,
        "optionsSchema": {
          "type": "object"
        },
        "report": {
          "type": "trace-anomaly-report",
          "version": "1",
          "renderer": "markdown"
        }
      },
      "modelKey": "default"
    },
    "input": {
      "executionId": "execution-1",
      "options": {
        "anchors": []
      }
    },
    "stages": [
      {
        "id": "prepare",
        "title": "准备证据",
        "state": "completed",
        "updatedAt": "2026-12-29T03:21:09.000Z"
      }
    ],
    "events": [
      {
        "seq": 1,
        "at": "2026-12-29T03:21:08.000Z",
        "runId": "diag-42",
        "requestId": "req-1",
        "analyzer": {
          "key": "trace-anomaly",
          "version": "1.0.0"
        },
        "type": "stage",
        "stageId": "prepare",
        "message": "开始准备证据"
      }
    ],
    "artifacts": {
      "progress": {
        "artifact": {
          "id": "artifact-77ab",
          "revision": "r1",
          "digest": "sha256:7a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b"
        },
        "visibility": "progress"
      }
    },
    "result": {
      "summary": "发现 1 处工具调用超时。",
      "findings": [],
      "report": {
        "type": "trace-anomaly-report",
        "version": "1",
        "renderer": "markdown",
        "sections": [
          {
            "type": "markdown",
            "title": "结论",
            "content": "查询订单的工具调用超时。"
          }
        ]
      }
    }
  },
  "canResumeRootCause": false,
  "capabilities": {
    "skillOptimization": {
      "available": false,
      "eligibleFindings": [],
      "reason": "skill-unrecorded"
    }
  }
}
```

### 读取任务制品

`GET /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}/artifacts/{artifactKey}`

按任务与调用者授权读取当前任务绑定 JSON 制品。旧版或已移除方案返回 404。progress 在执行中可读；final 仅完成后开放。catalog 为 PR711 报告的可选快照，其他方案无需提供。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `diagnosisId` (string)，路径，必填，最小 1 个字符 — 诊断编号。
- `artifactKey` (string)，路径，必填，匹配 `^[A-Za-z][A-Za-z0-9._-]{0,127}$` — 任务发布的制品 key，不固定为任何插件枚举。

#### 返回

- `200` — 成功
  返回一个 `DiagnosisJson` 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400`、`401`、`403`、`404`、`409`、`413`、`415`、`429`、`500`、`502`、`503` 等通用错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/runs/diag-42/artifacts/progress"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "stage": "review",
  "checkedSpans": 812,
  "findings": 1
}
```

### 从 Agent 调试报告创建诊断记录

`POST /v1/projects/{projectId}/diagnosis/runs/from-trace`

按 executionId 与报告生成时间 generatedAt 定位固定版本的 Agent 调试报告，并据此创建独立诊断记录。受理后返回新建的诊断任务，后续可通过任务详情读取进度与最终报告。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `executionId` (string)，必填，最小 1 个字符 — 被调试的执行。
  - `generatedAt` (string)，必填，format date-time — 报告的生成时间，取自 `TraceDiagnosisReport` 的 `generatedAt`。

#### 返回

- `201` — 使用固定版本的 Agent 调试报告创建独立诊断记录
  返回一个对象，字段如下：
    - `runId` (string)，必填，最小 1 个字符 — 新创建的诊断记录编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/runs/from-trace"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "executionId": "execution-1",
    "generatedAt": "2026-12-29T05:40:12.000Z"
  }'
```

响应：

```json
{
  "runId": "diag-45"
}
```
