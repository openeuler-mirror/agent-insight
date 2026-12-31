# 故障目录与运行环境

## WorkerReadiness（测试 Worker 就绪状态对象）

```json
{
  "ok": true,
  "needsWorker": false,
  "workers": [
    {
      "workerId": "worker-1",
      "hostname": "worker-1",
      "lastSeenAt": "2026-05-12T09:10:00.000Z",
      "version": "1.2.0"
    }
  ],
  "platforms": [
    {
      "id": "opencode",
      "label": "OpenCode",
      "readiness": "ready",
      "executable": "/usr/local/bin/opencode",
      "preflight_errors": []
    }
  ]
}
```

### 属性

- `ok` (boolean)，必填 — Worker 是否就绪。
- `needsWorker` (boolean)，必填 — 是否需要先启动 Worker。
- `workers` (array of object)，必填 — 在线 Worker 列表。
  - 每一项：
    - `workerId` (string)，必填，最小 1 个字符 — Worker 编号。
    - `hostname` (string)，必填，可为 null — Worker 的主机名。
    - `lastSeenAt` (string)，必填，format date-time — 最近一次上报的时间。
    - `version` (string)，必填，可为 null — Worker 版本号。
- `platforms` (array of object)，必填 — 各平台的就绪情况。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — 平台标识。
    - `label` (string)，必填 — 平台的显示名称。
    - `readiness` (enum)，必填，取值 `"ready"`、`"not_ready"` — 就绪状态：`ready` 就绪，`not_ready` 未就绪。
    - `executable` (string)，必填，可为 null — Worker 使用的可执行文件路径。
    - `preflight_errors` (array of string)，必填 — 预检查发现的错误列表。

## 端点

### 读取可用于受管可靠性测试的故障目录

`GET /v1/platform/fault-injection/faults`

读取可用于受管可靠性测试的故障目录，包括每个故障的注入方式、支持的平台和子模式。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；仅提供模拟状态通知场景。

#### 参数

- `platform` (string)，查询，最小 1 个字符 — 运行平台标识；省略时不按平台筛选。

#### 返回

- `200` — 读取可用于受管可靠性测试的故障目录
  返回一个对象，字段如下：
    - `faults` (array of object)，必填 — 故障列表。
      - 每一项：
        - `id` (string)，必填，最小 1 个字符 — 故障标识。
        - `name` (string)，必填，最小 1 个字符 — 故障名称。
        - `skillName` (string) — 用于注入该故障的 Skill 名称。
        - `description` (string) — 故障说明。
        - `injectionMethod` (string) — 注入方式的标识。
        - `injectionMethodLabel` (string) — 注入方式的显示名称。
        - `label` (string) — 故障的显示名称。
        - `labelZh` (string) — 故障的中文名称。
        - `labelEn` (string) — 故障的英文名称。
        - `platforms` (array of string)，可为 null — 支持该故障的平台列表；不限平台时为 `null`。
        - `submodes` (array of object) — 该故障的子模式列表。
          - 每一项：
            - `id` (string)，必填，最小 1 个字符 — 子模式标识。
            - `name` (string)，必填 — 子模式名称。
            - `description` (string) — 子模式说明。
            - `visible` (boolean) — 是否在界面上显示。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/faults?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "faults": [
    {
      "id": "tool-timeout",
      "name": "tool-timeout",
      "skillName": "fault-tool-timeout",
      "description": "让工具调用持续超时。",
      "injectionMethod": "prompt",
      "injectionMethodLabel": "提示词注入",
      "label": "工具调用超时",
      "labelZh": "工具调用超时",
      "labelEn": "Tool Timeout",
      "platforms": [
        "opencode"
      ],
      "submodes": [
        {
          "id": "consecutive-failures",
          "name": "连续失败",
          "description": "同一工具连续 3 次超时。",
          "visible": true
        }
      ]
    }
  ]
}
```

### 查看指定故障的内置 Skill 说明

`GET /v1/platform/fault-injection/faults/{name}/skill`

查看指定故障内置 Skill 的说明文件，返回文件路径、文件名和内容。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；提供说明模拟场景的 Markdown 文本。

#### 参数

- `name` (string)，路径，必填，最小 1 个字符 — 故障名称，取值为故障目录中的 `name`。

#### 返回

- `200` — 查看指定故障的内置 Skill 说明
  返回一个对象，字段如下：
    - `name` (string)，必填，最小 1 个字符 — 故障名称。
    - `fault` (string)，最小 1 个字符 — 故障标识。
    - `skill_name` (string)，最小 1 个字符 — Skill 名称，与 `skillName` 相同，供使用下划线风格字段的调用方读取。
    - `skillName` (string)，必填，最小 1 个字符 — Skill 名称。
    - `injection_method` (string) — 注入方式标识，与 `injectionMethod` 相同，供使用下划线风格字段的调用方读取。
    - `injectionMethod` (string) — 注入方式标识。
    - `path` (string) — Skill 文件路径。
    - `filename` (string)，必填，最小 1 个字符 — 文件名。
    - `content` (string)，必填 — Skill 文件内容。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/faults/tool-timeout/skill"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "tool-timeout",
  "fault": "tool-timeout",
  "skill_name": "fault-tool-timeout",
  "skillName": "fault-tool-timeout",
  "injection_method": "prompt",
  "injectionMethod": "prompt",
  "path": "skills/fault-tool-timeout/SKILL.md",
  "filename": "SKILL.md",
  "content": "---\nname: fault-tool-timeout\n---\n# 工具调用超时故障注入"
}
```

### 读取测试 Worker 就绪情况

`GET /v1/platform/fault-injection/health`

读取测试 Worker 的就绪情况，包括在线 Worker 以及各平台的可执行文件和预检查结果。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；读取当前进程的模拟 worker 心跳。

#### 返回

- `200` — 读取测试 Worker 就绪情况
  返回一个 [WorkerReadiness](#workerreadiness测试-worker-就绪状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/health"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "ok": true,
  "needsWorker": false,
  "workers": [
    {
      "workerId": "worker-1",
      "hostname": "worker-1",
      "lastSeenAt": "2026-05-12T09:10:00.000Z",
      "version": "1.2.0"
    }
  ],
  "platforms": [
    {
      "id": "opencode",
      "label": "OpenCode",
      "readiness": "ready",
      "executable": "/usr/local/bin/opencode",
      "preflight_errors": []
    }
  ]
}
```

### 读取在线 Worker 上可用的 Agent

`GET /v1/platform/fault-injection/platforms/{platform}/agents`

读取在线 Worker 上可用的 Agent，以及默认 Agent。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；仅提供 mock 平台的固定 Agent 选项。

#### 参数

- `platform` (string)，路径，必填，最小 1 个字符 — 运行平台标识。

#### 返回

- `200` — 读取在线 Worker 上可用的 Agent
  返回一个对象，字段如下：
    - `platform` (string)，必填，最小 1 个字符 — 运行平台标识。
    - `agents` (array of object)，必填 — 可用 Agent 列表。
      - 每一项：
        - `id` (string)，必填 — Agent 标识。
        - `label` (string) — Agent 的显示名称。
    - `default` (string)，必填，可为 null — 默认 Agent；没有时为 `null`。
    - `source` (enum)，必填，取值 `"worker"` — 数据来源，固定为 `worker`。
    - `workerId` (string)，必填，最小 1 个字符 — 提供数据的 Worker 编号。
    - `lastSeenAt` (string)，必填，format date-time — Worker 最近一次上报的时间。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/platforms/opencode/agents"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "platform": "opencode",
  "agents": [
    {
      "id": "order-agent",
      "label": "订单 Agent"
    }
  ],
  "default": "order-agent",
  "source": "worker",
  "workerId": "worker-1",
  "lastSeenAt": "2026-05-12T09:10:00.000Z"
}
```

### 读取在线 Worker 上可用的模型

`GET /v1/platform/fault-injection/platforms/{platform}/models`

读取在线 Worker 上可用的模型，以及默认模型。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；仅提供 mock 平台的固定模型选项。

#### 参数

- `platform` (string)，路径，必填，最小 1 个字符 — 运行平台标识。

#### 返回

- `200` — 读取在线 Worker 上可用的模型
  返回一个对象，字段如下：
    - `platform` (string)，必填，最小 1 个字符 — 运行平台标识。
    - `models` (array of object)，必填 — 可用模型列表。
      - 每一项：
        - `id` (string)，必填 — 模型标识。
        - `label` (string) — 模型的显示名称。
    - `default` (string)，必填，可为 null — 默认模型；没有时为 `null`。
    - `source` (enum)，必填，取值 `"worker"` — 数据来源，固定为 `worker`。
    - `workerId` (string)，必填，最小 1 个字符 — 提供数据的 Worker 编号。
    - `lastSeenAt` (string)，必填，format date-time — Worker 最近一次上报的时间。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/platforms/opencode/models"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "platform": "opencode",
  "models": [
    {
      "id": "gpt-4o-mini",
      "label": "GPT-4o mini"
    }
  ],
  "default": "gpt-4o-mini",
  "source": "worker",
  "workerId": "worker-1",
  "lastSeenAt": "2026-05-12T09:10:00.000Z"
}
```

### 读取受管测试的运行证据及可靠性标记

`GET /v1/platform/fault-injection/runs/{runId}/trace`

读取受管测试某次运行的证据，包括交互记录、各类标记和可靠性事件，以及评审结论。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；读取调用者所有的模拟任务状态及合成事件。

#### 参数

- `runId` (string)，路径，必填，最小 1 个字符 — 运行编号，取值为任务详情中的 `run_id`。

#### 返回

- `200` — 读取受管测试的运行证据及可靠性标记
  返回一个对象，字段如下：
    - `taskId` (string)，可为 null — 所属任务编号。
    - `taskKey` (string)，可为 null — 任务键。
    - `taskName` (string)，可为 null — 任务名称。
    - `framework` (string)，最小 1 个字符 — 运行框架。
    - `fault` (string)，最小 1 个字符 — 故障标识。
    - `submode` (string)，可为 null — 子模式标识。
    - `model` (string)，可为 null — 运行使用的模型。
    - `runId` (string)，必填，最小 1 个字符 — 运行编号。
    - `status` (enum)，必填，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 运行状态。
    - `error` (string)，可为 null — 错误信息；没有时为 `null`。
    - `judge` (object)，可为 null — 评审结论。
      - `outcome` (string)，必填，可为 null — 评审结果。
      - `faultContainmentStatus` (string)，必填，可为 null — 故障控制状态。
      - `reason` (string)，必填，可为 null — 评审理由。
    - `interactions` (array of object)，必填 — 交互记录列表。
    - `markers` (array of object)，必填 — 标记列表。
    - `pipelineMarkers` (array of object)，必填 — 流水线标记列表。
    - `rasMarkers` (array of object)，必填 — RAS 标记列表。
    - `reliabilityEvents` (array of object)，必填 — 可靠性事件列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/runs/run-1/trace"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "taskId": "task-1",
  "taskKey": "task-1",
  "taskName": "订单路由超时测试",
  "framework": "opencode",
  "fault": "tool-timeout",
  "submode": "consecutive-failures",
  "model": "gpt-4o-mini",
  "runId": "run-1",
  "status": "completed",
  "judge": {
    "outcome": "contained",
    "faultContainmentStatus": "contained",
    "reason": "Agent 切换到备用工具并完成任务。"
  },
  "interactions": [
    {
      "role": "assistant",
      "tool": "fallback_lookup"
    }
  ],
  "markers": [
    {
      "name": "recovery",
      "at": "2026-05-12T09:10:00.000Z"
    }
  ],
  "pipelineMarkers": [],
  "rasMarkers": [
    {
      "kind": "tool_timeout"
    }
  ],
  "reliabilityEvents": [
    {
      "event": "tool_timeout"
    }
  ]
}
```

### 下载受管测试 Worker 安装脚本

`GET /v1/platform/fault-injection/setup`

认证凭据通过请求会话或 Authorization 传递。下载内容不嵌入明文账号密钥。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；提供仅输出说明的下载样例。

#### 返回

- `200` — 下载受管测试 Worker 安装脚本
  - `Content-Type: text/x-shellscript`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/setup"
  -H "Authorization: Bearer <项目令牌>"
```

响应（Server-Sent Events）：

```text
#!/usr/bin/env bash
set -euo pipefail
# 安装受管测试 Worker 并注册到平台
install_worker() {
  curl -fsSL https://<平台地址>/v1/platform/fault-injection/setup | bash
}
```
