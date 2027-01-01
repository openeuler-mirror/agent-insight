# 设备注册与状态上报

## Capabilities（设备能力声明对象）

```json
{
  "platforms": [
    {
      "id": "opencode",
      "version": "1.0.0",
      "models": [
        "gpt-4o-mini"
      ],
      "benchmarkAgents": [
        {
          "id": "harbor",
          "models": [
            "gpt-4o-mini"
          ]
        }
      ],
      "evaluationAgents": [
        {
          "id": "opencode-default",
          "label": "OpenCode 默认 Agent",
          "traceAgentName": "opencode",
          "models": [
            "gpt-4o-mini"
          ]
        }
      ],
      "agents": [
        "order-agent"
      ],
      "actions": [
        "run_experiment_case"
      ],
      "agentCatalog": [
        {
          "id": "order-agent",
          "label": "订单 Agent",
          "models": [
            "gpt-4o-mini"
          ],
          "ready": true
        }
      ],
      "skillDeployment": {
        "protocolVersion": 1,
        "ready": true,
        "modes": [
          "execution_origin"
        ]
      },
      "runExperimentCase": {
        "version": 1,
        "returnsTraceId": true,
        "ready": true,
        "skillSnapshotVersion": 1,
        "multiTurn": true,
        "sessionContinuation": false,
        "conversationVersion": 1
      },
      "runBenchmarkCase": {
        "version": 1,
        "returnsTraceId": true,
        "ready": false,
        "skillSnapshotVersion": 1,
        "multiTurn": true,
        "sessionContinuation": false,
        "conversationVersion": 1,
        "unavailableReason": "未安装 Harbor 运行时"
      }
    }
  ]
}
```

### 属性

- `platforms` (array of [PlatformCapability](#platformcapability平台能力对象))，必填 — 客户端上报的各平台能力。
- `actions` (array of string) — 客户端支持的操作列表。
- `components` (object) — 客户端组件及其版本。
- `executionProfiles` (array of object) — 执行环境配置列表。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — 执行环境标识。
    - `version` (integer)，最小 1 — 执行环境版本号。
    - `environment` (object) — 执行环境变量。
- `executionBindings` (array of object) — 评测集与平台到执行环境的绑定关系。
  - 每一项：
    - `benchmarks` (array of string)，必填 — 绑定的 Benchmark 标识列表。
    - `platforms` (array of string)，必填 — 绑定的平台标识列表。
    - `profile` (string)，必填，最小 1 个字符 — 绑定的执行环境标识。
- `faultInjection` (object) — 故障注入能力。
  - `ready` (boolean)，必填 — 是否支持故障注入。
  - `note` (string) — 补充说明。
  - `maxParallel` (integer)，最小 1 — 允许的最大并行数。

## DeviceRegistration（设备登记请求对象）

```json
{
  "installToken": "<一次性安装令牌>",
  "client": {
    "name": "build-host-1",
    "hostname": "build-host-1",
    "ip": "10.0.0.21",
    "os": "Ubuntu 22.04",
    "arch": "x86_64",
    "agentVersion": "1.4.0",
    "supervisor": "systemd",
    "machineId": "6e1b2c3d4f5a4b6c8d7e9f0a1b2c3d4e"
  },
  "capabilities": {
    "platforms": [
      {
        "id": "opencode",
        "version": "1.0.0",
        "models": [
          "gpt-4o-mini"
        ],
        "benchmarkAgents": [
          {
            "id": "harbor",
            "models": [
              "gpt-4o-mini"
            ]
          }
        ],
        "evaluationAgents": [
          {
            "id": "opencode-default",
            "label": "OpenCode 默认 Agent",
            "traceAgentName": "opencode",
            "models": [
              "gpt-4o-mini"
            ]
          }
        ],
        "agents": [
          "order-agent"
        ],
        "actions": [
          "run_experiment_case"
        ],
        "agentCatalog": [
          {
            "id": "order-agent",
            "label": "订单 Agent",
            "models": [
              "gpt-4o-mini"
            ],
            "ready": true
          }
        ],
        "skillDeployment": {
          "protocolVersion": 1,
          "ready": true,
          "modes": [
            "execution_origin"
          ]
        },
        "runExperimentCase": {
          "version": 1,
          "returnsTraceId": true,
          "ready": true,
          "skillSnapshotVersion": 1,
          "multiTurn": true,
          "sessionContinuation": false,
          "conversationVersion": 1
        },
        "runBenchmarkCase": {
          "version": 1,
          "returnsTraceId": true,
          "ready": false,
          "skillSnapshotVersion": 1,
          "multiTurn": true,
          "sessionContinuation": false,
          "conversationVersion": 1,
          "unavailableReason": "未安装 Harbor 运行时"
        }
      }
    ]
  }
}
```

### 属性

- `installToken` (string)，必填，format password，最小 1 个字符 — 一次性安装令牌。
- `client` ([HostInfo](#hostinfo主机信息对象))，必填
- `capabilities` ([Capabilities](#capabilities设备能力声明对象))
- `installCollectors` (boolean) — 在登记成功时返回账号的采集 Key，要求令牌明确授权采集安装。
- `existingClientId` (string)，最小 1 个字符 — 重装时携带的设备编号。必须与请求中的设备 Bearer 凭据和一次性令牌归属匹配。
- `previousClientId` (string)，最小 1 个字符 — 重装前该设备的编号；首次注册时省略。

## ExecutionCapability（执行能力对象）

```json
{
  "version": 1,
  "returnsTraceId": true,
  "ready": true,
  "skillSnapshotVersion": 1,
  "multiTurn": true,
  "sessionContinuation": false,
  "conversationVersion": 1
}
```

### 属性

- `version` (integer)，必填，最小 1 — 执行能力版本号。
- `returnsTraceId` (boolean)，必填 — 执行后是否返回 Trace 编号。
- `ready` (boolean) — 当前是否可执行。
- `unavailableReason` (string) — 不可执行的原因。
- `skillSnapshotVersion` (integer)，最小 1 — 支持的 Skill 快照结构版本号。
- `multiTurn` (boolean) — 是否支持多轮对话。
- `sessionContinuation` (boolean) — 是否支持会话续接。
- `conversationVersion` (integer)，最小 1 — 支持的多轮对话结构版本号。

## HostInfo（主机信息对象）

```json
{
  "name": "build-host-1",
  "hostname": "build-host-1",
  "ip": "10.0.0.21",
  "os": "Ubuntu 22.04",
  "arch": "x86_64",
  "agentVersion": "1.4.0",
  "supervisor": "systemd",
  "machineId": "6e1b2c3d4f5a4b6c8d7e9f0a1b2c3d4e"
}
```

### 属性

- `name` (string) — 设备名称。
- `hostname` (string) — 主机名。
- `ip` (string) — IP 地址。
- `os` (string) — 操作系统及版本。
- `arch` (string) — CPU 架构。
- `agentVersion` (string) — 客户端版本号。
- `supervisor` (string) — 客户端的管理方式，例如 `systemd`。
- `machineId` (string) — 机器的唯一标识。

## PlatformCapability（平台能力对象）

```json
{
  "id": "opencode",
  "version": "1.0.0",
  "models": [
    "gpt-4o-mini"
  ],
  "benchmarkAgents": [
    {
      "id": "harbor",
      "models": [
        "gpt-4o-mini"
      ]
    }
  ],
  "evaluationAgents": [
    {
      "id": "opencode-default",
      "label": "OpenCode 默认 Agent",
      "traceAgentName": "opencode",
      "models": [
        "gpt-4o-mini"
      ]
    }
  ],
  "agents": [
    "order-agent"
  ],
  "actions": [
    "run_experiment_case"
  ],
  "agentCatalog": [
    {
      "id": "order-agent",
      "label": "订单 Agent",
      "models": [
        "gpt-4o-mini"
      ],
      "ready": true
    }
  ],
  "skillDeployment": {
    "protocolVersion": 1,
    "ready": true,
    "modes": [
      "execution_origin"
    ]
  },
  "runExperimentCase": {
    "version": 1,
    "returnsTraceId": true,
    "ready": true,
    "skillSnapshotVersion": 1,
    "multiTurn": true,
    "sessionContinuation": false,
    "conversationVersion": 1
  },
  "runBenchmarkCase": {
    "version": 1,
    "returnsTraceId": true,
    "ready": false,
    "skillSnapshotVersion": 1,
    "multiTurn": true,
    "sessionContinuation": false,
    "conversationVersion": 1,
    "unavailableReason": "未安装 Harbor 运行时"
  }
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 平台标识，例如 `opencode`。
- `version` (string) — 平台上报的能力结构版本号。
- `models` (array of string) — 平台上可用的模型列表。
- `benchmarkAgents` (array of object)，最大 64 项 — 已探测的 Benchmark Agent 与可用模型。OpenCode 显式上报空数组时，Benchmark 使用默认执行入口。设备的作答能力由 Benchmark Worker 另行确认。
  - 每一项：
    - `id` (string)，必填，最大 128 个字符 — Benchmark Agent 的标识。
    - `models` (array of string)，必填，最大 256 项 — 该 Agent 可用的模型列表。
- `evaluationAgents` (array of object)，最大 64 项 — 客户端探测后确认支持执行与 Trace 回传的 Agent。OpenCode 上报可见主 Agent，JiuwenSwarm 企业版上报实际 Agent ID。
  - 每一项：
    - `id` (string)，必填，匹配 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,113}$` — 评测 Agent 的标识。
    - `label` (string)，必填，最大 256 个字符 — 评测 Agent 的显示名称。
    - `traceAgentName` (string)，最大 128 个字符 — 上报 Trace 时使用的 Agent 名称。
    - `models` (array of string)，必填，最大 256 项 — 该 Agent 可用的模型列表。
- `agents` (array of string) — 平台上可用的 Agent 名称列表。
- `actions` (array of string) — 平台支持的操作列表。
- `agentCatalog` (array of object) — 平台上的 Agent 目录。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — Agent 标识。
    - `label` (string)，必填 — Agent 的显示名称。
    - `models` (array of string)，必填 — 该 Agent 可用的模型列表。
    - `ready` (boolean)，必填 — 该 Agent 当前是否可用。
    - `unavailableReason` (string) — Agent 不可用的原因。
- `skillDeployment` (object) — Skill 部署能力。
  - `protocolVersion` (integer)，必填，最小 1 — Skill 部署协议版本号。
  - `ready` (boolean)，必填 — 是否支持 Skill 部署。
  - `modes` (array of enum)，必填 — 支持的部署模式列表。
  - `backup` (enum)，取值 `"retained"` — 部署时的备份策略，`retained` 表示保留原文件备份。
  - `reload` (enum)，取值 `"restart_required"` — 部署后的生效方式，`restart_required` 表示需要重启 Agent。
- `runExperimentCase` ([ExecutionCapability](#executioncapability执行能力对象))
- `runBenchmarkCase` ([ExecutionCapability](#executioncapability执行能力对象))
- `parameterDefinitions` (array of object) — 执行参数定义列表。
  - 每一项：
    - `key` (string)，必填，最小 1 个字符 — 参数键。
    - `type` (enum)，必填，取值 `"string"`、`"number"`、`"boolean"`、`"enum"` — 参数类型。
    - `label` (string) — 参数的显示名称。
    - `default` (任意) — 参数默认值。
    - `options` (array of string) — 枚举参数的候选值。

## RegisteredDevice（已登记设备对象）

```json
{
  "clientId": "client-7f3a",
  "user": "user-1",
  "deviceCredential": "<设备凭据>",
  "unboundPrevious": false,
  "reused": true,
  "control": {
    "websocketUrl": "wss://<平台地址>/v1/clients/client-7f3a/ws",
    "pollUrl": "https://<平台地址>/v1/clients/client-7f3a/poll",
    "heartbeatIntervalSeconds": 30,
    "ackTimeoutSeconds": 10
  }
}
```

### 属性

- `clientId` (string)，必填，最小 1 个字符 — 分配给设备的编号，后续请求中作为 `clientId` 使用。
- `user` (string)，必填，最小 1 个字符 — 设备所属的用户标识。
- `deviceCredential` (string)，必填，format password — 设备的访问凭据，用于后续请求的 Bearer 认证，只在注册时返回。
- `captureKey` (string)，format password — 请求含采集安装权限并成功登记时返回的个人采集 Key。
- `unboundPrevious` (boolean)，必填 — 是否已解除原设备编号与账号的绑定。
- `reused` (boolean)，必填 — 是否复用了重装前的设备身份。
- `control` (object)，必填，可为 null — 使用 Mock 时返回 null。
  - `websocketUrl` (string)，必填，format uri — 命令通道的 WebSocket 地址。
  - `pollUrl` (string)，必填，format uri — 命令轮询地址。
  - `heartbeatIntervalSeconds` (integer)，必填，最小 1 — 建议的心跳间隔，单位为秒。
  - `ackTimeoutSeconds` (integer)，必填，最小 1 — 消息确认的超时时间，单位为秒。

## Heartbeat（设备心跳对象）

```json
{
  "agentVersion": "1.4.0",
  "status": "online",
  "service": {
    "health": "healthy",
    "supervisor": "systemd",
    "startedAt": "2026-05-12T08:30:00.000Z",
    "restartCount": 0
  }
}
```

### 属性

- `agentVersion` (string) — 客户端版本号。
- `status` (enum)，取值 `"online"`、`"degraded"`、`"offline"` — 设备状态：`online` 在线，`degraded` 降级运行，`offline` 离线。
- `service` (object) — 设备上采集服务的运行信息。
  - `health` (enum)，必填，取值 `"healthy"`、`"degraded"`、`"unknown"` — 服务健康状态：`healthy` 正常，`degraded` 降级，`unknown` 未知。
  - `supervisor` (string) — 托管服务的进程名称或管理方式。
  - `startedAt` (string)，format date-time — 服务的启动时间。
  - `restartCount` (integer)，最小 0 — 服务重启次数。

## ConfigLoad（配置加载结果对象）

```json
{
  "platform": "opencode",
  "configVersion": "3",
  "status": "loaded",
  "scope": "user",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "rasProcessId": "ras-1",
  "loadedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `platform` (string)，必填，最小 1 个字符 — 配置所属的平台。
- `configVersion` (string)，必填，最小 1 个字符 — 已加载的配置版本号。
- `status` (enum)，必填，取值 `"written"`、`"loaded"`、`"failed"`、`"version_mismatch"` — 加载结果：`written` 已写入配置文件，`loaded` 已被运行时加载，`failed` 加载失败，`version_mismatch` 与当前投递的版本不一致。
- `scope` (string) — 配置生效范围。
- `checksum` (string) — 配置内容的校验值。
- `rasProcessId` (string) — 加载配置的 RAS 进程标识。
- `loadedAt` (string)，format date-time — 完成加载的时间。
- `error` ([ApiError](../conventions.md#apierror错误对象))

## ConfigSnapshot（配置快照对象）

```json
{
  "configRef": "cfg-1",
  "clientId": "client-7f3a",
  "platform": "opencode",
  "scope": "user",
  "schemaVersion": "1",
  "configVersion": "3",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "correlation": {
    "commandId": "cmd-9"
  },
  "expiresAt": "2026-05-12T09:40:00.000Z",
  "config": {
    "recovery.notify_user_on_warning": true
  }
}
```

### 属性

- `configRef` (string)，必填，最小 1 个字符 — 配置引用标识。
- `clientId` (string)，必填，最小 1 个字符 — 领取该配置的设备编号。
- `platform` (string)，必填，最小 1 个字符 — 配置所属的平台。
- `scope` (string)，必填 — 配置生效范围。
- `schemaVersion` (string)，必填，最小 1 个字符 — 配置结构版本号。
- `configVersion` (string)，必填，最小 1 个字符 — 配置版本号。
- `checksum` (string)，必填，最小 1 个字符 — 配置内容的校验值。
- `correlation` (object)，必填，可为 null — 关联信息，例如触发该配置的命令；没有时为 `null`。
- `expiresAt` (string)，必填，format date-time — 配置的过期时间，过期后不再下发。
- `config` (object)，必填 — 配置内容，结构由对应的配置 Schema 定义。

## 端点

### 一次性令牌换取设备身份

`POST /v1/projects/{projectId}/platform/reliability/clients/register`

一次性令牌绑定项目及账号。重装时可同时提交现有设备编号与 Bearer 凭据，同账号验证通过后复用设备身份。含采集安装权限的令牌可以同时领取个人采集 Key。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[DeviceRegistration](#deviceregistration设备登记请求对象)，属性见上文。

#### 返回

- `201` — 一次性令牌换取设备身份
  返回一个 [RegisteredDevice](#registereddevice已登记设备对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/reliability/clients/register"
  -H "Authorization: Bearer <DeviceBearer>"
  -H "Content-Type: application/json"
  -d '{
    "installToken": "<一次性安装令牌>",
    "client": {
      "name": "build-host-1",
      "hostname": "build-host-1",
      "ip": "10.0.0.21",
      "os": "Ubuntu 22.04",
      "arch": "x86_64",
      "agentVersion": "1.4.0",
      "supervisor": "systemd",
      "machineId": "6e1b2c3d4f5a4b6c8d7e9f0a1b2c3d4e"
    },
    "capabilities": {
      "platforms": [
        {
          "id": "opencode",
          "version": "1.0.0",
          "models": [
            "gpt-4o-mini"
          ],
          "benchmarkAgents": [
            {
              "id": "harbor",
              "models": [
                "gpt-4o-mini"
              ]
            }
          ],
          "evaluationAgents": [
            {
              "id": "opencode-default",
              "label": "OpenCode 默认 Agent",
              "traceAgentName": "opencode",
              "models": [
                "gpt-4o-mini"
              ]
            }
          ],
          "agents": [
            "order-agent"
          ],
          "actions": [
            "run_experiment_case"
          ],
          "agentCatalog": [
            {
              "id": "order-agent",
              "label": "订单 Agent",
              "models": [
                "gpt-4o-mini"
              ],
              "ready": true
            }
          ],
          "skillDeployment": {
            "protocolVersion": 1,
            "ready": true,
            "modes": [
              "execution_origin"
            ]
          },
          "runExperimentCase": {
            "version": 1,
            "returnsTraceId": true,
            "ready": true,
            "skillSnapshotVersion": 1,
            "multiTurn": true,
            "sessionContinuation": false,
            "conversationVersion": 1
          },
          "runBenchmarkCase": {
            "version": 1,
            "returnsTraceId": true,
            "ready": false,
            "skillSnapshotVersion": 1,
            "multiTurn": true,
            "sessionContinuation": false,
            "conversationVersion": 1,
            "unavailableReason": "未安装 Harbor 运行时"
          }
        }
      ]
    }
  }'
```

响应：

```json
{
  "clientId": "client-7f3a",
  "user": "user-1",
  "deviceCredential": "<设备凭据>",
  "unboundPrevious": false,
  "reused": true,
  "control": {
    "websocketUrl": "wss://<平台地址>/v1/clients/client-7f3a/ws",
    "pollUrl": "https://<平台地址>/v1/clients/client-7f3a/poll",
    "heartbeatIntervalSeconds": 30,
    "ackTimeoutSeconds": 10
  }
}
```

### 记录设备在线时间和运行状态

`POST /v1/projects/{projectId}/platform/reliability/clients/heartbeat`

设备定时上报在线状态和采集服务的运行情况，并领取待下发的 RAS 配置。响应给出服务端时间和建议的下次心跳间隔。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[Heartbeat](#heartbeat设备心跳对象)，属性见上文。

#### 返回

- `200` — 记录设备在线时间和运行状态
  返回一个对象，字段如下：
    - `serverTime` (string)，必填，format date-time — 服务端当前时间。
    - `nextHeartbeatSeconds` (integer)，必填，最小 1 — 建议的下次心跳间隔，单位为秒。
    - `refreshCapabilities` (boolean)，必填 — 是否需要重新上报设备能力。
    - `pendingConfigs` (array of object)，最大 3 项 — 当前设备可领取的 RAS 配置。未领取或未确认写入的配置会随心跳重复返回，直到过期。
      - 每一项：
        - `platform` (enum)，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — 配置所属的平台。
        - `configRef` (string)，必填，最小 1 个字符 — 配置引用标识。
        - `configVersion` (string)，必填，最小 1 个字符 — 配置版本号。
        - `checksum` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 配置内容的校验值，格式为 `sha256:` 加 64 位十六进制字符。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/reliability/clients/heartbeat"
  -H "Authorization: Bearer <DeviceBearer>"
  -H "Content-Type: application/json"
  -d '{
    "agentVersion": "1.4.0",
    "status": "online",
    "service": {
      "health": "healthy"
    }
  }'
```

响应：

```json
{
  "serverTime": "2026-05-12T09:10:00.000Z",
  "nextHeartbeatSeconds": 30,
  "refreshCapabilities": false
}
```

### 确认设备加载的 RAS 配置结果

`POST /v1/projects/{projectId}/platform/reliability/clients/config-loads`

设备凭据决定目标设备。成功加载的版本与当前投递不一致时返回 409。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[ConfigLoad](#configload配置加载结果对象)，属性见上文。

#### 返回

- `200` — 接受配置已写入设备、已被运行时加载或加载失败的回执。
  返回一个对象，字段如下：
    - `ok` (boolean)，必填 — 请求是否已受理。
    - `deliveryStatus` (string)，必填，最小 1 个字符 — 配置当前的投递状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/reliability/clients/config-loads"
  -H "Authorization: Bearer <DeviceBearer>"
  -H "Content-Type: application/json"
  -d '{
    "platform": "opencode",
    "configVersion": "3",
    "status": "loaded",
    "scope": "user",
    "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "rasProcessId": "ras-1",
    "loadedAt": "2026-05-12T09:10:00.000Z"
  }'
```

响应：

```json
{
  "ok": true,
  "deliveryStatus": "ras_loaded"
}
```

### 读取仅对当前设备可用的配置快照

`GET /v1/projects/{projectId}/platform/reliability/clients/config-snapshots/{configRef}`

设备按配置引用读取仅对本设备可见的配置快照。响应携带 `ETag`，其值为配置校验值；请求头 `If-None-Match` 与之相同时返回 304。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `configRef` (string)，路径，必填，最小 1 个字符 — 配置引用标识，取值为待领取配置中的 `configRef`。
- `If-None-Match` (string)，请求头 — 上次响应的 `ETag` 值；配置校验值未变化时返回 304。

#### 返回

- `200` — 读取仅对当前设备可用的配置快照
  - 响应头 `ETag` (string)
  返回一个 [ConfigSnapshot](#configsnapshot配置快照对象) 对象。
- `304` — 配置校验值未改变
  - 响应头 `ETag` (string)
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/platform/reliability/clients/config-snapshots/cfg-1"
  -H "Authorization: Bearer <DeviceBearer>"
```

响应：

```json
{
  "configRef": "cfg-1",
  "clientId": "client-7f3a",
  "platform": "opencode",
  "scope": "user",
  "schemaVersion": "1",
  "configVersion": "3",
  "checksum": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "correlation": {
    "commandId": "cmd-9"
  },
  "expiresAt": "2026-05-12T09:40:00.000Z",
  "config": {
    "recovery.notify_user_on_warning": true
  }
}
```
