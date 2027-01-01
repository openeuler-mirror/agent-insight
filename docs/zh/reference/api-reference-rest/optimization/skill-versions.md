# 版本操作

针对 Skill 的某个版本：登记外部验证结果，下载版本打包，读取或重新解析 SKILL.md 中描述的流程。流程解析结果包含步骤、分支和循环等信息，用于生成流程图。

## FlowState（流程解析状态对象）

```json
{
  "parsed": true,
  "flow": {
    "summary": "订单路由 Skill 的执行流程",
    "steps": [
      {
        "id": "step-1",
        "name": "解析订单信息",
        "description": "读取订单来源、金额和目的地。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-2",
        "name": "判断是否为跨境订单",
        "description": "根据目的地判断订单是否跨境。",
        "type": "decision",
        "controlFlowType": "conditional"
      },
      {
        "id": "step-3",
        "name": "计算税费",
        "description": "为跨境订单计算关税。",
        "type": "action",
        "controlFlowType": "conditional",
        "isOptional": true
      },
      {
        "id": "step-4",
        "name": "选择发货仓库",
        "description": "按目的地匹配仓库。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-5",
        "name": "生成发货单",
        "description": "输出仓库和运单信息。",
        "type": "output",
        "controlFlowType": "required",
        "isOptional": false
      }
    ],
    "branches": [
      {
        "condition": "订单目的地在境外",
        "trueStepId": "step-3",
        "falseStepId": "step-4"
      }
    ],
    "loopGroups": [
      {
        "id": "loop-1",
        "loopCondition": "对订单中的每个商品",
        "bodyStepIds": [
          "step-3"
        ],
        "expectedMinCount": 1,
        "expectedMaxCount": 50
      }
    ]
  },
  "parsedAt": "2026-05-12T09:10:00.000Z",
  "mermaidCode": "flowchart TD\n  step-1[解析订单信息] --> step-2{是否为跨境订单}\n  step-2 -->|是| step-3[计算税费]\n  step-2 -->|否| step-4[选择发货仓库]\n  step-3 --> step-4\n  step-4 --> step-5((生成发货单))"
}
```

### 属性

- `parsed` 为 `false`：
  - `parsed` (enum)，必填，取值 `false` — 解析状态，固定为 `false`，表示该版本尚未解析。
- 或 `parsed` 为 `true`：
  - `parsed` (enum)，必填，取值 `true` — 解析状态，固定为 `true`。
  - `flow` (object)，必填 — 解析得到的流程结构。
    - `steps` (array of object)，必填 — 流程中的步骤列表，按执行顺序排列。
      - 每一项：
        - `id` (string)，必填，最小 1 个字符 — 步骤编号，供分支和循环引用。
        - `name` (string)，必填 — 步骤名称。
        - `description` (string)，必填 — 步骤说明，描述该步骤完成的操作和目的。
        - `type` (enum)，必填，取值 `"action"`、`"decision"`、`"output"` — 步骤类型：`action` 表示操作，`decision` 表示条件判断，`output` 表示输出结果。
        - `controlFlowType` (enum)，取值 `"required"`、`"conditional"`、`"loop"`、`"optional"`、`"handoff"` — 控制流类型：`required` 表示必须执行，`optional` 表示可选执行，`conditional` 表示按条件执行，`loop` 表示循环执行，`handoff` 表示移交给他方处理。
        - `isOptional` (boolean) — 是否为可选步骤。
    - `branches` (array of object) — 两路条件分支列表。
      - 每一项：
        - `condition` (string)，必填 — 分支条件。
        - `trueStepId` (string)，必填，最小 1 个字符 — 条件成立时执行的步骤编号。
        - `falseStepId` (string)，必填，最小 1 个字符 — 条件不成立时执行的步骤编号。
    - `conditionalGroups` (array of object) — 多路条件分支列表，每个分组按一个条件在多个分支中选择执行。
      - 每一项：
        - `id` (string)，必填 — 条件分组编号。
        - `condition` (string)，必填 — 分组条件。
        - `branches` (array of object)，必填 — 该条件下的各个分支。
          - 每一项：
            - `label` (string)，必填 — 分支的标签。
            - `stepIds` (array of string)，必填 — 该分支包含的步骤编号。
    - `loopGroups` (array of object) — 循环结构列表。
      - 每一项：
        - `id` (string)，必填 — 循环分组编号。
        - `loopCondition` (string)，必填 — 循环条件或遍历对象。
        - `bodyStepIds` (array of string)，必填 — 循环体内步骤的编号。
        - `expectedMinCount` (integer)，最小 0 — 循环预期最少执行次数。
        - `expectedMaxCount` (integer)，最小 0 — 循环预期最多执行次数。
    - `summary` (string) — 流程的概要说明。
  - `parsedAt` (string)，format date-time — 完成解析的时间。
  - `mermaidCode` (string) — 流程对应的 Mermaid 流程图代码。

## ParsedFlow（流程解析结果对象）

```json
{
  "parsed": true,
  "flow": {
    "summary": "订单路由 Skill 的执行流程",
    "steps": [
      {
        "id": "step-1",
        "name": "解析订单信息",
        "description": "读取订单来源、金额和目的地。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-2",
        "name": "判断是否为跨境订单",
        "description": "根据目的地判断订单是否跨境。",
        "type": "decision",
        "controlFlowType": "conditional"
      },
      {
        "id": "step-3",
        "name": "计算税费",
        "description": "为跨境订单计算关税。",
        "type": "action",
        "controlFlowType": "conditional",
        "isOptional": true
      },
      {
        "id": "step-4",
        "name": "选择发货仓库",
        "description": "按目的地匹配仓库。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-5",
        "name": "生成发货单",
        "description": "输出仓库和运单信息。",
        "type": "output",
        "controlFlowType": "required",
        "isOptional": false
      }
    ],
    "branches": [
      {
        "condition": "订单目的地在境外",
        "trueStepId": "step-3",
        "falseStepId": "step-4"
      }
    ],
    "loopGroups": [
      {
        "id": "loop-1",
        "loopCondition": "对订单中的每个商品",
        "bodyStepIds": [
          "step-3"
        ],
        "expectedMinCount": 1,
        "expectedMaxCount": 50
      }
    ]
  },
  "parsedAt": "2026-05-12T09:10:00.000Z",
  "mermaidCode": "flowchart TD\n  step-1[解析订单信息] --> step-2{是否为跨境订单}\n  step-2 -->|是| step-3[计算税费]\n  step-2 -->|否| step-4[选择发货仓库]\n  step-3 --> step-4\n  step-4 --> step-5((生成发货单))"
}
```

### 属性

- `parsed` (enum)，必填，取值 `true` — 解析状态，固定为 `true`。
- `flow` (object)，必填 — 解析得到的流程结构。
  - `steps` (array of object)，必填 — 流程中的步骤列表，按执行顺序排列。
    - 每一项：
      - `id` (string)，必填，最小 1 个字符 — 步骤编号，供分支和循环引用。
      - `name` (string)，必填 — 步骤名称。
      - `description` (string)，必填 — 步骤说明，描述该步骤完成的操作和目的。
      - `type` (enum)，必填，取值 `"action"`、`"decision"`、`"output"` — 步骤类型：`action` 表示操作，`decision` 表示条件判断，`output` 表示输出结果。
      - `controlFlowType` (enum)，取值 `"required"`、`"conditional"`、`"loop"`、`"optional"`、`"handoff"` — 控制流类型：`required` 表示必须执行，`optional` 表示可选执行，`conditional` 表示按条件执行，`loop` 表示循环执行，`handoff` 表示移交给他方处理。
      - `isOptional` (boolean) — 是否为可选步骤。
  - `branches` (array of object) — 两路条件分支列表。
    - 每一项：
      - `condition` (string)，必填 — 分支条件。
      - `trueStepId` (string)，必填，最小 1 个字符 — 条件成立时执行的步骤编号。
      - `falseStepId` (string)，必填，最小 1 个字符 — 条件不成立时执行的步骤编号。
  - `conditionalGroups` (array of object) — 多路条件分支列表，每个分组按一个条件在多个分支中选择执行。
    - 每一项：
      - `id` (string)，必填 — 条件分组编号。
      - `condition` (string)，必填 — 分组条件。
      - `branches` (array of object)，必填 — 该条件下的各个分支。
        - 每一项：
          - `label` (string)，必填 — 分支的标签。
          - `stepIds` (array of string)，必填 — 该分支包含的步骤编号。
  - `loopGroups` (array of object) — 循环结构列表。
    - 每一项：
      - `id` (string)，必填 — 循环分组编号。
      - `loopCondition` (string)，必填 — 循环条件或遍历对象。
      - `bodyStepIds` (array of string)，必填 — 循环体内步骤的编号。
      - `expectedMinCount` (integer)，最小 0 — 循环预期最少执行次数。
      - `expectedMaxCount` (integer)，最小 0 — 循环预期最多执行次数。
  - `summary` (string) — 流程的概要说明。
- `parsedAt` (string)，format date-time — 完成解析的时间。
- `mermaidCode` (string) — 流程对应的 Mermaid 流程图代码。

## 端点

### 登记外部验证结果

`POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/verification`

发布候选后可登记通过或失败，可修改未激活版本的结果。激活是独立操作。版本已激活时，需先切换到其他版本，才能登记失败。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。
- 请求体（JSON，必填）：
  - `result` (enum)，必填，取值 `"passed"`、`"failed"` — 外部验证结果：`passed` 表示验证通过，`failed` 表示验证失败。
  - `note` (string)，最大 2000 个字符 — 验证结果的补充说明，最多 2000 个字符。

#### 返回

- `200` — 已登记结果
  返回一个 [SkillVersionSummary](common.md#skillversionsummary版本摘要对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 分类错误及日志定位编号

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions/3/verification"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "result": "passed",
    "note": "已在预发环境验证通过。"
  }'
```

响应：

```json
{
  "version": 4,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "changeLog": "补充跨境订单的税费计算说明。",
  "optimizationVerification": "platform",
  "externalVerification": {
    "status": "passed",
    "verifiedAt": "2026-05-12T09:10:00.000Z",
    "verifiedBy": "ops@example.com",
    "note": "已在预发环境验证通过。"
  }
}
```

### 下载版本

`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/download`

下载指定版本的 ZIP 包，包含该版本的 `SKILL.md` 和全部文件。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。

#### 返回

- `200` — 指定版本的 ZIP 包，包含 SKILL.md 和版本文件。
  - `Content-Type: application/zip`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 读取流程解析结果

`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`

读取指定版本的流程解析状态。已解析时同时返回缓存的解析结果。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。

#### 返回

- `200` — 读取指定版本的流程解析状态和缓存结果
  返回一个 [FlowState](#flowstate流程解析状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions/3/parse-flow"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "parsed": true,
  "flow": {
    "summary": "订单路由 Skill 的执行流程",
    "steps": [
      {
        "id": "step-1",
        "name": "解析订单信息",
        "description": "读取订单来源、金额和目的地。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-2",
        "name": "判断是否为跨境订单",
        "description": "根据目的地判断订单是否跨境。",
        "type": "decision",
        "controlFlowType": "conditional"
      },
      {
        "id": "step-3",
        "name": "计算税费",
        "description": "为跨境订单计算关税。",
        "type": "action",
        "controlFlowType": "conditional",
        "isOptional": true
      },
      {
        "id": "step-4",
        "name": "选择发货仓库",
        "description": "按目的地匹配仓库。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-5",
        "name": "生成发货单",
        "description": "输出仓库和运单信息。",
        "type": "output",
        "controlFlowType": "required",
        "isOptional": false
      }
    ],
    "branches": [
      {
        "condition": "订单目的地在境外",
        "trueStepId": "step-3",
        "falseStepId": "step-4"
      }
    ],
    "loopGroups": [
      {
        "id": "loop-1",
        "loopCondition": "对订单中的每个商品",
        "bodyStepIds": [
          "step-3"
        ],
        "expectedMinCount": 1,
        "expectedMaxCount": 50
      }
    ]
  },
  "parsedAt": "2026-05-12T09:10:00.000Z",
  "mermaidCode": "flowchart TD\n  step-1[解析订单信息] --> step-2{是否为跨境订单}\n  step-2 -->|是| step-3[计算税费]\n  step-2 -->|否| step-4[选择发货仓库]\n  step-3 --> step-4\n  step-4 --> step-5((生成发货单))"
}
```

### 重新解析流程

`POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`

重新解析指定版本的 Skill 流程并替换缓存结果，返回新的解析结果。请求体为空对象。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。
- 请求体（JSON）：

#### 返回

- `200` — 重新解析指定版本的 Skill 流程
  返回一个 [ParsedFlow](#parsedflow流程解析结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/order-routing/versions/3/parse-flow"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{}'
```

响应：

```json
{
  "parsed": true,
  "flow": {
    "summary": "订单路由 Skill 的执行流程",
    "steps": [
      {
        "id": "step-1",
        "name": "解析订单信息",
        "description": "读取订单来源、金额和目的地。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-2",
        "name": "判断是否为跨境订单",
        "description": "根据目的地判断订单是否跨境。",
        "type": "decision",
        "controlFlowType": "conditional"
      },
      {
        "id": "step-3",
        "name": "计算税费",
        "description": "为跨境订单计算关税。",
        "type": "action",
        "controlFlowType": "conditional",
        "isOptional": true
      },
      {
        "id": "step-4",
        "name": "选择发货仓库",
        "description": "按目的地匹配仓库。",
        "type": "action",
        "controlFlowType": "required",
        "isOptional": false
      },
      {
        "id": "step-5",
        "name": "生成发货单",
        "description": "输出仓库和运单信息。",
        "type": "output",
        "controlFlowType": "required",
        "isOptional": false
      }
    ],
    "branches": [
      {
        "condition": "订单目的地在境外",
        "trueStepId": "step-3",
        "falseStepId": "step-4"
      }
    ],
    "loopGroups": [
      {
        "id": "loop-1",
        "loopCondition": "对订单中的每个商品",
        "bodyStepIds": [
          "step-3"
        ],
        "expectedMinCount": 1,
        "expectedMaxCount": 50
      }
    ]
  },
  "parsedAt": "2026-05-12T09:10:00.000Z",
  "mermaidCode": "flowchart TD\n  step-1[解析订单信息] --> step-2{是否为跨境订单}\n  step-2 -->|是| step-3[计算税费]\n  step-2 -->|否| step-4[选择发货仓库]\n  step-3 --> step-4\n  step-4 --> step-5((生成发货单))"
}
```
