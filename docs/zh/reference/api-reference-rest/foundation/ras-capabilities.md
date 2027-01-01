# RAS 能力与集中配置

## RasCatalog（RAS 能力目录对象）

```json
{
  "version": 3,
  "domains": [
    {
      "id": "tool-reliability",
      "kinds": [
        "tool_timeout"
      ],
      "anchor": "ras-anchor",
      "priority": 1,
      "detectionSkill": "ras-detect",
      "reviewSkill": "ras-review",
      "streamKinds": [
        "tool_timeout"
      ],
      "kindOverrides": {},
      "configSchema": {
        "timeoutSeconds": {
          "type": "integer"
        }
      },
      "configDefaults": {
        "timeoutSeconds": 60
      },
      "label": {
        "zh": "工具可靠性",
        "en": "Tool Reliability"
      },
      "submodes": [
        {
          "id": "tool-timeout.consecutive",
          "domainId": "tool-reliability",
          "parentId": "tool-timeout",
          "parent": {
            "zh": "工具调用超时",
            "en": "Tool Timeout"
          },
          "subMode": {
            "zh": "连续超时",
            "en": "Consecutive Timeouts"
          },
          "anomalyKind": "tool_timeout",
          "severities": [
            "warning",
            "critical"
          ],
          "detects": {
            "zh": "同一工具连续 3 次调用超时。",
            "en": "The same tool timed out three times in a row."
          },
          "recoverySummary": {
            "zh": "延长超时时间或切换备用工具。",
            "en": "Extend the timeout or switch to a fallback tool."
          },
          "recoveryActions": [
            "retry_with_backoff"
          ],
          "runtimeKeys": {
            "timeoutSeconds": "60"
          },
          "prompts": [
            {
              "key": "detect",
              "role": "system",
              "severityBand": "warning",
              "label": {
                "zh": "检测提示词",
                "en": "Detection prompt"
              },
              "templateZh": "判断是否存在连续的工具调用超时。",
              "templateEn": "Decide whether consecutive tool timeouts occurred."
            }
          ],
          "primaryFaults": [
            "tool-timeout"
          ]
        }
      ]
    }
  ],
  "submodes": [
    {
      "id": "tool-timeout.consecutive",
      "domainId": "tool-reliability",
      "parentId": "tool-timeout",
      "parent": {
        "zh": "工具调用超时",
        "en": "Tool Timeout"
      },
      "subMode": {
        "zh": "连续超时",
        "en": "Consecutive Timeouts"
      },
      "anomalyKind": "tool_timeout",
      "severities": [
        "warning",
        "critical"
      ],
      "detects": {
        "zh": "同一工具连续 3 次调用超时。",
        "en": "The same tool timed out three times in a row."
      },
      "recoverySummary": {
        "zh": "延长超时时间或切换备用工具。",
        "en": "Extend the timeout or switch to a fallback tool."
      },
      "recoveryActions": [
        "retry_with_backoff"
      ],
      "runtimeKeys": {
        "timeoutSeconds": "60"
      },
      "prompts": [
        {
          "key": "detect",
          "role": "system",
          "severityBand": "warning",
          "label": {
            "zh": "检测提示词",
            "en": "Detection prompt"
          },
          "templateZh": "判断是否存在连续的工具调用超时。",
          "templateEn": "Decide whether consecutive tool timeouts occurred."
        }
      ],
      "primaryFaults": [
        "tool-timeout"
      ]
    }
  ],
  "recovery": {
    "global": {
      "notify_user_on_warning": true
    },
    "actions": [
      "retry_with_backoff"
    ]
  },
  "kindLabels": {
    "tool_timeout": {
      "zh": "工具调用超时",
      "en": "Tool Timeout"
    }
  }
}
```

### 属性

- `version` (integer)，必填，最小 0 — 目录版本号。
- `domains` (array of object)，必填 — 检测领域列表。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — 领域标识。
    - `kinds` (array of string)，必填 — 领域包含的异常类型列表。
    - `anchor` (string)，可为 null — 领域的锚点 Skill 名称；没有时为 `null`。
    - `priority` (integer)，最小 0 — 领域优先级，数值越小优先级越高。
    - `detectionSkill` (string)，可为 null — 用于检测该领域的 Skill 名称。
    - `reviewSkill` (string)，可为 null — 用于复查该领域的 Skill 名称。
    - `streamKinds` (array of string) — 流式检测的异常类型列表。
    - `kindOverrides` (object，值为 array of string) — 按异常类型覆盖的配置。
    - `configSchema` (object)，必填 — 领域配置的结构定义。
    - `configDefaults` (object)，必填 — 领域配置的默认值。
    - `label` (object) — 领域的显示名称。
      - `zh` (string) — 中文名称。
      - `en` (string) — 英文名称。
    - `submodes` (array of [RasSubmode](#rassubmoderas-子模式对象))，必填 — 领域下的子模式列表。
- `submodes` (array of [RasSubmode](#rassubmoderas-子模式对象))，必填 — 全部子模式的平铺列表。
- `recovery` (object)，必填 — 恢复动作配置。
  - `global` (object)，必填 — 全局恢复配置。
  - `actions` (array of string) — 恢复动作列表。
- `kindLabels` (object，值为 object)，必填 — 异常类型的显示名称，键为异常类型。
  - 每一项：
    - `zh` (string) — 中文名称。
    - `en` (string) — 英文名称。

## RasSubmode（RAS 子模式对象）

```json
{
  "id": "tool-timeout.consecutive",
  "domainId": "tool-reliability",
  "parentId": "tool-timeout",
  "parent": {
    "zh": "工具调用超时",
    "en": "Tool Timeout"
  },
  "subMode": {
    "zh": "连续超时",
    "en": "Consecutive Timeouts"
  },
  "anomalyKind": "tool_timeout",
  "severities": [
    "warning",
    "critical"
  ],
  "detects": {
    "zh": "同一工具连续 3 次调用超时。",
    "en": "The same tool timed out three times in a row."
  },
  "recoverySummary": {
    "zh": "延长超时时间或切换备用工具。",
    "en": "Extend the timeout or switch to a fallback tool."
  },
  "recoveryActions": [
    "retry_with_backoff"
  ],
  "runtimeKeys": {
    "timeoutSeconds": "60"
  },
  "prompts": [
    {
      "key": "detect",
      "role": "system",
      "severityBand": "warning",
      "label": {
        "zh": "检测提示词",
        "en": "Detection prompt"
      },
      "templateZh": "判断是否存在连续的工具调用超时。",
      "templateEn": "Decide whether consecutive tool timeouts occurred."
    }
  ],
  "primaryFaults": [
    "tool-timeout"
  ]
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 子模式标识。
- `domainId` (string)，最小 1 个字符 — 所属领域的标识。
- `parentId` (string)，必填，最小 1 个字符 — 父级子模式的标识。
- `parent` (object) — 父级子模式的显示名称。
  - `zh` (string) — 中文名称。
  - `en` (string) — 英文名称。
- `subMode` (object) — 子模式的显示名称。
  - `zh` (string) — 中文名称。
  - `en` (string) — 英文名称。
- `anomalyKind` (string)，必填，最小 1 个字符 — 对应的异常类型。
- `severities` (array of string) — 适用的严重级别列表。
- `detects` (object) — 检测说明。
  - `zh` (string) — 中文说明。
  - `en` (string) — 英文说明。
- `recoverySummary` (object) — 恢复摘要。
  - `zh` (string) — 中文摘要。
  - `en` (string) — 英文摘要。
- `recoveryActions` (array of string) — 恢复动作列表。
- `runtimeKeys` (object，值为 string) — 运行时使用的配置键。
- `prompts` (array of object) — 检测提示词列表。
  - 每一项：
    - `key` (string)，必填，最小 1 个字符 — 提示词键。
    - `role` (string)，必填，最小 1 个字符 — 提示词所属的角色。
    - `severityBand` (string) — 适用的严重级别范围。
    - `label` (object) — 提示词的显示名称。
      - `zh` (string) — 中文名称。
      - `en` (string) — 英文名称。
    - `templateZh` (string)，可为 null — 中文提示词模板。
    - `templateEn` (string)，可为 null — 英文提示词模板。
- `primaryFaults` (array of string) — 主要用于复现该子模式的故障列表。

## RasCapabilityConfig（RAS 检测与恢复配置对象）

```json
{
  "enabled": true,
  "detectors": {
    "tool_timeout": {
      "enabled": true
    }
  },
  "recovery": {
    "notify_user_on_warning": true
  }
}
```

### 属性

- `enabled` (boolean)，必填 — 是否启用 RAS 能力。
- `detectors` (object，值为 object)，必填 — 各检测器的开关，键为异常类型。
- `recovery` (object)，必填 — 恢复配置。
  - `notify_user_on_warning` (boolean)，必填 — 检测到告警级别的问题时是否通知用户。

## RasCapabilityEnvelope（RAS 集中配置对象）

```json
{
  "platform": "opencode",
  "syncEnabled": true,
  "revision": 3,
  "updatedAt": "2026-05-12T09:00:00.000Z",
  "config": {
    "enabled": true,
    "detectors": {
      "tool_timeout": {
        "enabled": true
      }
    },
    "recovery": {
      "notify_user_on_warning": true
    }
  },
  "platformExtras": {}
}
```

### 属性

- `platform` (enum)，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — 配置所属的平台。
- `syncEnabled` (boolean)，必填 — 是否允许设备拉取该平台的集中配置。
- `revision` (integer)，必填，最小 0 — 配置修订号，每次修改后递增。
- `updatedAt` (string)，必填，format date-time — 配置最近一次更新的时间。
- `config` ([RasCapabilityConfig](#rascapabilityconfigras-检测与恢复配置对象))，必填
- `platformExtras` (object) — 平台扩展配置。

## 端点

### 读取 RAS 检测与恢复能力目录

`GET /v1/platform/agent-ras/catalog`

读取平台内置的 RAS 检测与恢复能力目录，包括检测领域、子模式、提示词和恢复动作。

#### 参数

- `force` (enum)，查询，取值 `"0"`、`"1"` — 设为 1 时重新读取目录。

#### 返回

- `200` — 读取 RAS 检测与恢复能力目录
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `catalog` ([RasCatalog](#rascatalogras-能力目录对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/agent-ras/catalog?force=1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "status": "ok",
  "catalog": {
    "version": 3,
    "domains": [
      {
        "id": "tool-reliability",
        "kinds": [
          "tool_timeout"
        ],
        "anchor": "ras-anchor",
        "priority": 1,
        "detectionSkill": "ras-detect",
        "reviewSkill": "ras-review",
        "streamKinds": [
          "tool_timeout"
        ],
        "kindOverrides": {},
        "configSchema": {
          "timeoutSeconds": {
            "type": "integer"
          }
        },
        "configDefaults": {
          "timeoutSeconds": 60
        },
        "label": {
          "zh": "工具可靠性",
          "en": "Tool Reliability"
        },
        "submodes": [
          {
            "id": "tool-timeout.consecutive",
            "domainId": "tool-reliability",
            "parentId": "tool-timeout",
            "parent": {
              "zh": "工具调用超时",
              "en": "Tool Timeout"
            },
            "subMode": {
              "zh": "连续超时",
              "en": "Consecutive Timeouts"
            },
            "anomalyKind": "tool_timeout",
            "severities": [
              "warning",
              "critical"
            ],
            "detects": {
              "zh": "同一工具连续 3 次调用超时。",
              "en": "The same tool timed out three times in a row."
            },
            "recoverySummary": {
              "zh": "延长超时时间或切换备用工具。",
              "en": "Extend the timeout or switch to a fallback tool."
            },
            "recoveryActions": [
              "retry_with_backoff"
            ],
            "runtimeKeys": {
              "timeoutSeconds": "60"
            },
            "prompts": [
              {
                "key": "detect",
                "role": "system",
                "severityBand": "warning",
                "label": {
                  "zh": "检测提示词",
                  "en": "Detection prompt"
                },
                "templateZh": "判断是否存在连续的工具调用超时。",
                "templateEn": "Decide whether consecutive tool timeouts occurred."
              }
            ],
            "primaryFaults": [
              "tool-timeout"
            ]
          }
        ]
      }
    ],
    "submodes": [
      {
        "id": "tool-timeout.consecutive",
        "domainId": "tool-reliability",
        "parentId": "tool-timeout",
        "parent": {
          "zh": "工具调用超时",
          "en": "Tool Timeout"
        },
        "subMode": {
          "zh": "连续超时",
          "en": "Consecutive Timeouts"
        },
        "anomalyKind": "tool_timeout",
        "severities": [
          "warning",
          "critical"
        ],
        "detects": {
          "zh": "同一工具连续 3 次调用超时。",
          "en": "The same tool timed out three times in a row."
        },
        "recoverySummary": {
          "zh": "延长超时时间或切换备用工具。",
          "en": "Extend the timeout or switch to a fallback tool."
        },
        "recoveryActions": [
          "retry_with_backoff"
        ],
        "runtimeKeys": {
          "timeoutSeconds": "60"
        },
        "prompts": [
          {
            "key": "detect",
            "role": "system",
            "severityBand": "warning",
            "label": {
              "zh": "检测提示词",
              "en": "Detection prompt"
            },
            "templateZh": "判断是否存在连续的工具调用超时。",
            "templateEn": "Decide whether consecutive tool timeouts occurred."
          }
        ],
        "primaryFaults": [
          "tool-timeout"
        ]
      }
    ],
    "recovery": {
      "global": {
        "notify_user_on_warning": true
      },
      "actions": [
        "retry_with_backoff"
      ]
    },
    "kindLabels": {
      "tool_timeout": {
        "zh": "工具调用超时",
        "en": "Tool Timeout"
      }
    }
  }
}
```

### 读取或导出账号的 RAS 集中配置

`GET /v1/platform/agent-ras/config`

无 format 时返回配置和版本。按 format 可下载 YAML 或可导入的 JSON 文件。

#### 参数

- `platform` (enum)，查询，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — Agent 运行平台标识。
- `format` (enum)，查询，取值 `"yaml"`、`"json-export"` — 导出格式：`yaml` 导出 YAML 文件，`json-export` 导出可导入的 JSON 文件；省略时返回配置对象。

#### 返回

- `200` — 读取或导出账号的 RAS 集中配置
  返回一个对象，字段如下：
    - `status` 为 `"ok"`：
      - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
      - `envelope` ([RasCapabilityEnvelope](#rascapabilityenveloperas-集中配置对象))，必填
    - 或 `platform` 为 `"opencode"` 或 `"openjiuwen"` 或 `"xiaoo"`：
      - `platform` (enum)，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — 配置所属的平台。
      - `syncEnabled` (boolean)，必填 — 是否允许设备拉取该平台的集中配置。
      - `revision` (integer)，必填，最小 0 — 配置修订号，每次修改后递增。
      - `updatedAt` (string)，必填，format date-time — 配置最近一次更新的时间。
      - `config` ([RasCapabilityConfig](#rascapabilityconfigras-检测与恢复配置对象))，必填
      - `platformExtras` (object) — 平台扩展配置。
  - `Content-Type: text/yaml`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/agent-ras/config?platform=opencode&format=yaml"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "status": "ok",
  "envelope": {
    "platform": "opencode",
    "syncEnabled": true,
    "revision": 3,
    "updatedAt": "2026-05-12T09:00:00.000Z",
    "config": {
      "enabled": true,
      "detectors": {
        "tool_timeout": {
          "enabled": true
        }
      },
      "recovery": {
        "notify_user_on_warning": true
      }
    },
    "platformExtras": {}
  }
}
```

### 保存账号的 RAS 集中配置

`PUT /v1/platform/agent-ras/config`

按平台分开保存。设备主动拉取集中配置，本机明确设置的字段优先。

#### 参数

- `platform` (enum)，查询，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — Agent 运行平台标识。
- 请求体（JSON，必填）：
  - `syncEnabled` (boolean) — 是否允许设备拉取该平台的集中配置。
  - `config` ([RasCapabilityConfig](#rascapabilityconfigras-检测与恢复配置对象))
  - `platformExtras` (object) — 平台扩展配置。

#### 返回

- `200` — 保存账号的 RAS 集中配置
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `envelope` ([RasCapabilityEnvelope](#rascapabilityenveloperas-集中配置对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/platform/agent-ras/config?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "syncEnabled": true,
    "config": {
      "enabled": true,
      "detectors": {
        "tool_timeout": {
          "enabled": true
        }
      },
      "recovery": {
        "notify_user_on_warning": true
      }
    },
    "platformExtras": {}
  }'
```

响应：

```json
{
  "status": "ok",
  "envelope": {
    "platform": "opencode",
    "syncEnabled": true,
    "revision": 3,
    "updatedAt": "2026-05-12T09:00:00.000Z",
    "config": {
      "enabled": true,
      "detectors": {
        "tool_timeout": {
          "enabled": true
        }
      },
      "recovery": {
        "notify_user_on_warning": true
      }
    },
    "platformExtras": {}
  }
}
```

### 领取项目对应的 RAS 集中配置

`GET /v1/projects/{projectId}/platform/ras-config`

未启用集中同步或该平台不支持同步时 config 为 null。本机继续使用已配置的策略。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `platform` (enum)，查询，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"`，默认 `"opencode"` — Agent 运行平台标识。

#### 返回

- `200` — 领取项目对应的 RAS 集中配置
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `platform` (enum)，必填，取值 `"opencode"`、`"openjiuwen"`、`"xiaoo"` — 配置所属的平台。
    - `syncEnabled` (boolean)，必填 — 是否启用了集中同步。
    - `revision` (integer)，必填，最小 0 — 配置修订号。
    - `updatedAt` (string)，必填，format date-time — 配置最近一次更新的时间。
    - `config` (object)，必填 — 集中配置内容；未启用同步或平台不支持时为 `null`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/platform/ras-config?platform=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "status": "ok",
  "platform": "opencode",
  "syncEnabled": true,
  "revision": 3,
  "updatedAt": "2026-05-12T09:00:00.000Z",
  "config": {
    "enabled": true,
    "detectors": {
      "tool_timeout": {
        "enabled": true
      }
    },
    "recovery": {
      "notify_user_on_warning": true
    }
  }
}
```
