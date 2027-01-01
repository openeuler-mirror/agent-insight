# 实验执行端

## ExperimentAgents（实验 Agent 诊断对象）

```json
{
  "agents": [
    {
      "name": "订单路由评测",
      "platform": "opencode",
      "label": "订单路由",
      "frameworks": [
        "opencode"
      ],
      "executable": true,
      "targets": [
        {
          "targetKey": "opencode:order-agent",
          "clientId": "client-7f3a",
          "host": "worker-1",
          "hostname": "worker-1",
          "platform": "opencode",
          "agent": "order-agent",
          "models": [
            {
              "id": "1",
              "label": "订单路由"
            }
          ],
          "lastSeenAt": "2026-05-12T09:10:00.000Z",
          "supportsGenericTrace": true
        }
      ]
    }
  ]
}
```

### 属性

- `agents` (array of object)，必填 — Agent 列表。
  - 每一项：
    - `name` (string)，必填，范围 1 到 256 个字符 — 名称。
    - `platform` (string) — 与 name 共同标识评测 Agent。
    - `traceAgentName` (string) — 目录上报的历史 Trace 名称，适用于具有稳定 ID 的 Agent。
    - `label` (string) — 显示名称。
    - `traces` (integer)，最小 0 — Trace 列表。
    - `frameworks` (array of string)，必填 — Agent 上报过的框架列表。
    - `executable` (boolean)，必填 — 该 Agent 是否可以在当前设备上执行。
    - `targets` (array of object)，必填 — 执行目标列表。
      - 每一项：
        - `targetKey` (string)，必填，范围 1 到 256 个字符 — 执行目标标识，格式为 `<平台>:<Agent>`。
        - `clientId` (string)，必填，范围 1 到 256 个字符 — 设备编号。
        - `host` (string) — 主机名缺失时用于展示的设备名称。
        - `hostname` (string)，可为 null — 主机名；未知时为 `null`。
        - `platform` (string)，必填，范围 1 到 256 个字符 — 运行平台标识，例如 `opencode`。
        - `agent` (string)，必填，范围 1 到 256 个字符 — Agent 名称。
        - `models` (array of object)，必填 — 可选模型列表。
          - 每一项：
            - `id` (string)，必填 — 编号。
            - `label` (string)，必填 — 显示名称。
        - `lastSeenAt` (string)，format date-time — 最近一次在线时间。
        - `supportsGenericTrace` (boolean)，必填 — 设备是否支持通用 Trace 上报。
        - `supportsMultiTurn` (boolean) — 设备支持 OpenCode 在同一会话内按序执行多轮命令。
        - `supportsSkillSnapshot` (boolean) — 设备是否支持 Skill 快照。
        - `supportsTriggerRouting` (boolean) — 设备是否支持触发路由评测。
        - `supportsFaultInjection` (boolean) — 设备是否支持故障注入。
        - `supportsBenchmark` (boolean) — 设备是否支持 Benchmark 运行。
        - `benchmarkKeys` (array of string) — 设备支持的 Benchmark 标识列表。
        - `preparableBenchmarkKeys` (array of string) — 设备支持环境准备的 Benchmark 标识列表。
        - `supportsEnvironmentPreparation` (boolean) — 设备是否支持 Benchmark 环境准备。
        - `benchmarkUnavailableReason` (string)，可为 null — Benchmark 不可用的原因；可用时为 `null`。
        - `benchmarkUnavailableReasons` (object，值为 string) — 按 Benchmark 列出的不可用原因。
        - `parameterDefinitions` (array of [RuntimeDefinition](common.md#runtimedefinition运行时定义对象)) — 运行时参数定义列表。
        - `benchmarkEnvironments` (object，值为 object) — Benchmark 环境信息。
          - 每一项：
            - `profile` (`ExecutionProfile`)，必填
            - `models` (array of object)，必填 — 可选模型列表。
- `traceGenerationDiagnostics` (array of object) — Trace 生成过程中的诊断信息列表。
  - 每一项：
    - `code` (string)，必填，范围 1 到 256 个字符 — 错误码。
    - `message` (string)，必填 — 说明信息。
    - `clientId` (string) — 设备编号。
    - `host` (string) — 主机名。
    - `platform` (string) — 运行平台标识，例如 `opencode`。

## BenchmarkTarget（Benchmark 执行端对象）

```json
{
  "clientId": "client-7f3a",
  "name": "订单路由评测",
  "hostname": "worker-1",
  "platform": "opencode",
  "agents": [
    "order-agent"
  ],
  "models": [
    "new"
  ],
  "ready": true,
  "canPrepare": true,
  "unavailableReasons": [
    "设备离线"
  ],
  "missingCapabilities": [
    "skill_snapshot"
  ],
  "parameterDefinitions": [
    {
      "runtimeKey": "opencode",
      "displayName": "OpenCode",
      "definitionDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "templateRevision": "1",
      "targets": [
        {
          "platform": "opencode",
          "agent": "order-agent"
        }
      ],
      "parameters": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
          "type": "string",
          "default": "60"
        }
      ],
      "presets": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "values": {
            "order_id": "ord-1001"
          }
        }
      ]
    }
  ],
  "status": "completed",
  "lastSeenAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `clientId` (string)，必填，范围 1 到 256 个字符 — 设备编号。
- `name` (string)，必填 — 设备上的 Agent 名称。
- `hostname` (string)，必填，可为 null — 主机名。
- `os` (string)，可为 null — 设备操作系统；未知时为 `null`。
- `arch` (string)，可为 null — 设备 CPU 架构；未知时为 `null`。
- `platform` (string)，必填，匹配 `^[a-z][a-z0-9-]{0,63}$` — 运行平台标识，例如 `opencode`。
- `agents` (array of string)，必填 — Agent 列表。
- `models` (array of string)，必填 — 设备上可用的模型列表。
- `ready` (boolean)，必填 — 设备是否就绪。
- `supportsAgentSkill` (boolean) — 设备是否支持加载 Agent Skill。
- `supportsSkillGroups` (boolean) — 设备是否支持 Skill 分组。
- `canPrepare` (boolean)，必填 — 设备是否支持环境准备。
- `unavailableReasons` (array of string)，必填 — 设备不可用的原因列表。
- `missingCapabilities` (array of string)，必填 — 设备缺失的能力列表。
- `parameterDefinitions` (array of [RuntimeDefinition](common.md#runtimedefinition运行时定义对象))，必填 — 运行时参数定义列表。
- `executionProfile` (`ExecutionProfile`)
  - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
  - `label` (string) — 显示名称。
  - `definitionDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 参数定义的摘要。
  - `backendKey` (string)，范围 1 到 256 个字符
  - `sandbox` (string)
  - `sourceRevision` (string)
  - `implementationDigest` (string)，匹配 `^sha256:[0-9a-f]{64}$`
  - `artifactDigest` (string)，匹配 `^sha256:[0-9a-f]{64}$`
  - `network` (enum)，取值 `"deny"`、`"allow"`、`"client-default"`
  - `resources` (object)
    - `cpu` (number)，必填，最小 0
    - `memoryMiB` (integer)，必填，最小 0
    - `pids` (integer)，必填，最小 0
  - `timeouts` (object)
    - `prepareSeconds` (integer)，必填，最小 0
    - `cleanupSeconds` (integer)，必填，最小 0
  - `targets` (array of object) — 执行目标列表。
    - 每一项：
      - `platform` (string)，必填，匹配 `^[a-z][a-z0-9-]{0,63}$` — 运行平台标识，例如 `opencode`。
      - `agents` (array of string)，必填 — Agent 列表。
  - `models` (array of string) — 可选模型列表。
- `status` (string) — 设备状态。
- `serviceHealth` (string) — 设备上执行服务的健康状态。
- `lastSeenAt` (string)，format date-time — 最近一次在线时间。

## 端点

### 查询可用的实验执行端

`GET /v1/projects/{projectId}/evaluation/execution-targets`

查询可用的实验执行端。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `view` (enum)，查询，取值 `"agents"` — 省略时返回默认执行端。agents 返回调用者有权使用的设备、支持的 Agent 和设备上报的模型。历史 Trace 数量在可用时返回。

#### 返回

- `200` — 平台已配置的执行端及普通实验的执行参数范围
  返回一个对象，字段如下：
    - 包含 `items`：
      - `limits` (object) — 并发与超时的取值范围。
        - `defaultConcurrency` (integer)，必填 — 默认并发数。
        - `maxConcurrency` (integer)，必填 — 最大并发数。
        - `defaultTimeoutSeconds` (integer)，必填 — 默认超时，单位为秒。
        - `minTimeoutSeconds` (integer)，必填 — 最小超时，单位为秒。
        - `maxTimeoutSeconds` (integer)，必填 — 最大超时，单位为秒。
      - `items` (array of object)，必填 — 当前页的记录列表。
        - 每一项：
          - `key` (string)，必填 — 标识键。
          - `version` (string)，必填 — 版本号。
    - 或 包含 `agents`：
      - `agents` (array of object)，必填 — Agent 列表。
        - 每一项：
          - `name` (string)，必填，范围 1 到 256 个字符 — 名称。
          - `platform` (string) — 与 name 共同标识评测 Agent。
          - `traceAgentName` (string) — 目录上报的历史 Trace 名称，适用于具有稳定 ID 的 Agent。
          - `label` (string) — 显示名称。
          - `traces` (integer)，最小 0 — Trace 列表。
          - `frameworks` (array of string)，必填 — Agent 上报过的框架列表。
          - `executable` (boolean)，必填 — 该 Agent 是否可以在当前设备上执行。
          - `targets` (array of object)，必填 — 执行目标列表。
            - 每一项：
              - `targetKey` (string)，必填，范围 1 到 256 个字符 — 执行目标标识，格式为 `<平台>:<Agent>`。
              - `clientId` (string)，必填，范围 1 到 256 个字符 — 设备编号。
              - `host` (string) — 主机名缺失时用于展示的设备名称。
              - `hostname` (string)，可为 null — 主机名；未知时为 `null`。
              - `platform` (string)，必填，范围 1 到 256 个字符 — 运行平台标识，例如 `opencode`。
              - `agent` (string)，必填，范围 1 到 256 个字符 — Agent 名称。
              - `models` (array of object)，必填 — 可选模型列表。
                - 每一项：
                  - `id` (string)，必填 — 编号。
                  - `label` (string)，必填 — 显示名称。
              - `lastSeenAt` (string)，format date-time — 最近一次在线时间。
              - `supportsGenericTrace` (boolean)，必填 — 设备是否支持通用 Trace 上报。
              - `supportsMultiTurn` (boolean) — 设备支持 OpenCode 在同一会话内按序执行多轮命令。
              - `supportsSkillSnapshot` (boolean) — 设备是否支持 Skill 快照。
              - `supportsTriggerRouting` (boolean) — 设备是否支持触发路由评测。
              - `supportsFaultInjection` (boolean) — 设备是否支持故障注入。
              - `supportsBenchmark` (boolean) — 设备是否支持 Benchmark 运行。
              - `benchmarkKeys` (array of string) — 设备支持的 Benchmark 标识列表。
              - `preparableBenchmarkKeys` (array of string) — 设备支持环境准备的 Benchmark 标识列表。
              - `supportsEnvironmentPreparation` (boolean) — 设备是否支持 Benchmark 环境准备。
              - `benchmarkUnavailableReason` (string)，可为 null — Benchmark 不可用的原因；可用时为 `null`。
              - `benchmarkUnavailableReasons` (object，值为 string) — 按 Benchmark 列出的不可用原因。
              - `parameterDefinitions` (array of [RuntimeDefinition](common.md#runtimedefinition运行时定义对象)) — 运行时参数定义列表。
              - `benchmarkEnvironments` (object，值为 object) — Benchmark 环境信息。
                - 每一项：
                  - `profile` (`ExecutionProfile`)，必填
                  - `models` (array of object)，必填 — 可选模型列表。
      - `traceGenerationDiagnostics` (array of object) — Trace 生成过程中的诊断信息列表。
        - 每一项：
          - `code` (string)，必填，范围 1 到 256 个字符 — 错误码。
          - `message` (string)，必填 — 说明信息。
          - `clientId` (string) — 设备编号。
          - `host` (string) — 主机名。
          - `platform` (string) — 运行平台标识，例如 `opencode`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/execution-targets?view=agents"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "agents": [
    {
      "name": "订单路由评测",
      "platform": "opencode",
      "label": "订单路由",
      "frameworks": [
        "opencode"
      ],
      "executable": true,
      "targets": [
        {
          "targetKey": "opencode:order-agent",
          "clientId": "client-7f3a",
          "host": "worker-1",
          "hostname": "worker-1",
          "platform": "opencode",
          "agent": "order-agent",
          "models": [
            {
              "id": "1",
              "label": "订单路由"
            }
          ],
          "lastSeenAt": "2026-05-12T09:10:00.000Z",
          "supportsGenericTrace": true
        }
      ]
    }
  ]
}
```

### 按评测集版本列出执行目标

`GET /v1/platform/execution-targets`

按指定评测集版本列出设备、Agent、模型和参数模板。

#### 参数

- `projectId` (string)，查询，必填，范围 1 到 256 个字符 — 项目编号。
- `datasetId` (string)，查询，必填，范围 1 到 256 个字符 — 评测集编号。
- `revision` (string)，查询，必填，匹配 `^[1-9][0-9]{0,18}$` — 评测集版本号。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `benchmarkKey` (string)，必填，范围 1 到 256 个字符 — Benchmark 标识。
    - `items` (array of [BenchmarkTarget](#benchmarktargetbenchmark-执行端对象))，必填 — 当前页的记录列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/platform/execution-targets?projectId=default&datasetId=6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e&revision=3"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "benchmarkKey": "swe-bench-lite",
  "items": []
}
```
