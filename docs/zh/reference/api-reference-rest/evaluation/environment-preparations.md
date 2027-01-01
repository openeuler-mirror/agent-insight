# 评测环境准备

## EnvironmentTask（环境准备任务对象）

```json
{
  "taskId": "task-1",
  "contextDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "state": "ready",
  "message": "服务暂时不可用。",
  "issues": [
    {
      "code": "INTERNAL_ERROR",
      "message": "服务暂时不可用。"
    }
  ]
}
```

### 属性

- `taskId` (string)，必填，范围 1 到 256 个字符 — 任务编号。
- `contextDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 环境准备上下文的摘要，用于校验准备结果是否仍然有效。
- `state` (enum)，必填，取值 `"checking"`、`"preparing"`、`"ready"`、`"needs_action"`、`"failed"` — 任务状态：`checking` 检查中，`preparing` 准备中，`ready` 就绪，`needs_action` 需要处理，`failed` 失败。
- `phase` (enum)，取值 `"queued"`、`"checking"` — Harbor 环境检查的设备接单阶段
- `message` (string)，必填 — 状态说明。
- `issues` (array of object)，必填 — 环境检查发现的问题列表；没有问题时为空数组。
  - 每一项：
    - `code` (string)，必填，范围 1 到 256 个字符 — 问题代码。
    - `message` (string)，必填 — 问题说明。
- `durationHint` (enum)，取值 `"first_install_minutes"`、`"minutes"` — 预计耗时等级：`first_install_minutes` 为首次安装需数分钟，`minutes` 为需数分钟。

## 端点

### 按本次选择或源实验检查并准备设备环境

`POST /v1/projects/{projectId}/evaluation/experiments/environment-preparations`

按本次选择或源实验检查并准备设备环境。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - 提交评测集时同时提交该版本与摘要。仅 Skill A/B 的 Trace 样本可以使用 null 数据集。相同请求 ID 重试复用同一准备任务。：
    - `requestId` (string)，必填，匹配 `^[A-Za-z0-9_-]{8,100}$` — 请求编号。
    - `datasetId` (string)，必填，范围 1 到 256 个字符，可为 null — 评测集编号。
    - `datasetRevision` (string)，匹配 `^[1-9][0-9]{0,18}$` — 评测集版本号。
    - `datasetDigest` (string)，匹配 `^sha256:[0-9a-f]{64}$` — 评测集内容摘要。
    - `clientId` (string)，必填，范围 1 到 256 个字符 — 设备编号。
    - `platform` (string)，必填，匹配 `^[a-z][a-z0-9-]{0,63}$` — 运行平台标识，例如 `opencode`。
    - `agent` (string)，必填，范围 1 到 128 个字符 — Agent 名称。
    - `model` (string)，最大 512 个字符 — 模型名称。
    - `timeoutSeconds` (integer)，范围 30 到 86400 — Harbor 省略该字段时沿用 Task 时限。其他 Benchmark 必填且上限为 3600 秒。
    - `concurrency` (integer)，必填，范围 1 到 1024 — 并发数。
    - `caseIds` (array of string)，必填，范围 0 到 500 项 — 用例编号列表。
    - `mode` (enum)，必填，取值 `"generate"`、`"skill-ab"`、`"trigger"` — 模式。
    - `agentSkill` (`BenchmarkAgentSkill`) — 参与评测的 Agent Skill。
      - `name` (string)，必填，匹配 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$` — 名称。
      - `version` (integer)，必填，范围 0 到 2147483647 — 版本号。
      - `compare` (boolean)，默认 `false` — 同题执行 A、B 两组。省略 groups 时 A 组不加载，B 组加载当前版本。
      - `groups` (object) — 仅 compare 为 true 时可用。control 为 A 组，只能为当前工作版本 version 或 null。skill 为 B 组。null 表示不加载，两组值必须不同。
        - `control` (integer)，必填，范围 0 到 2147483647，可为 null
        - `skill` (integer)，必填，范围 0 到 2147483647，可为 null — Skill 名称。
    - `agentOptions` ([BenchmarkAgentOptions](common.md#benchmarkagentoptionsbenchmark-agent-选项对象))
    - `reliability` (`ReliabilitySelection`) — 可靠性评估结果。
      - `classes` (array of string)，必填，最小 1 项 — 故障类别列表。
      - `conditions` (array of string) — 故障条件列表。
  - 或 以源实验保存的执行参数发起环境准备；拒绝已导入提交物的历史 Benchmark 实验。：
    - `requestId` (string)，必填，匹配 `^[A-Za-z0-9_-]{8,100}$` — 请求编号。
    - `sourceExperimentId` (string)，必填，范围 1 到 256 个字符 — 来源实验编号。

#### 返回

- `202` — 任务已登记；源实验无需环境准备时返回 skipped。
  返回一个对象，字段如下：
    - 包含 `taskId`、`contextDigest`、`message`、`issues`：
      - `taskId` (string)，必填，范围 1 到 256 个字符 — 任务编号。
      - `contextDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 环境准备上下文的摘要，用于校验准备结果是否仍然有效。
      - `state` (enum)，必填，取值 `"checking"`、`"preparing"`、`"ready"`、`"needs_action"`、`"failed"` — 任务状态：`checking` 检查中，`preparing` 准备中，`ready` 就绪，`needs_action` 需要处理，`failed` 失败。
      - `phase` (enum)，取值 `"queued"`、`"checking"` — Harbor 环境检查的设备接单阶段
      - `message` (string)，必填 — 状态说明。
      - `issues` (array of object)，必填 — 环境检查发现的问题列表；没有问题时为空数组。
        - 每一项：
          - `code` (string)，必填，范围 1 到 256 个字符 — 问题代码。
          - `message` (string)，必填 — 问题说明。
      - `durationHint` (enum)，取值 `"first_install_minutes"`、`"minutes"` — 预计耗时等级：`first_install_minutes` 为首次安装需数分钟，`minutes` 为需数分钟。
    - 或 `state` 为 `"skipped"`：
      - `state` (enum)，必填，取值 `"skipped"` — 状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件过大
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/environment-preparations"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "requestId": "req-10001",
    "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "datasetRevision": "3",
    "datasetDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "clientId": "client-7f3a",
    "platform": "opencode",
    "agent": "order-agent",
    "model": "gpt-4o-mini",
    "concurrency": 2,
    "caseIds": [
      "case-1"
    ],
    "mode": "generate"
  }'
```

响应：

```json
{
  "taskId": "task-1",
  "contextDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "state": "ready",
  "message": "服务暂时不可用。",
  "issues": [
    {
      "code": "INTERNAL_ERROR",
      "message": "服务暂时不可用。"
    }
  ]
}
```

### 查询当前项目的环境检查任务及需要处理的问题

`GET /v1/projects/{projectId}/evaluation/experiments/environment-preparations/{taskId}`

查询当前项目的环境检查任务及需要处理的问题。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `taskId` (string)，路径，必填，范围 1 到 256 个字符 — 任务编号。

#### 返回

- `200` — 成功
  返回一个 [EnvironmentTask](#environmenttask环境准备任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/environment-preparations/task-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "taskId": "task-1",
  "contextDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "state": "ready",
  "message": "服务暂时不可用。",
  "issues": [
    {
      "code": "INTERNAL_ERROR",
      "message": "服务暂时不可用。"
    }
  ]
}
```
