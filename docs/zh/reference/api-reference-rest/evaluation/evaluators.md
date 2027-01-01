# 评估器管理

## Collection（评估器集合对象）

```json
{
  "revision": "3",
  "evaluators": [
    {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  ]
}
```

### 属性

- `revision` (string)，必填 — 版本号，从 1 开始递增。
- `evaluators` (array of [Evaluator](#evaluator评估器对象))，必填 — 评估器列表。

## Evaluator（评估器对象）

```json
{
  "id": "1",
  "name": "order-routing",
  "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "category": "res",
  "status": "ready",
  "evaluatorType": "LLM",
  "llmConfig": {
    "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
    "model": "gpt-4o-mini"
  }
}
```

### 属性

- `category` 为 `"res"` 或 `"traj"`：
  - `id` (string)，必填，最小 1 个字符 — 评估器编号。
  - `name` (string)，必填，匹配 `^[A-Za-z][A-Za-z0-9_-]{1,63}$` — 评估器名称。
  - `description` (string)，必填，最大 200 个字符 — 评估器说明。
  - `category` (enum)，必填，取值 `"res"`、`"traj"` — 评估类别：`res` 为结果评估，`traj` 为轨迹评估。
  - `status` (enum)，必填，取值 `"draft"`、`"ready"` — 评估器状态。
  - `evaluatorType` (enum)，必填，取值 `"LLM"` — 评估器类型：`LLM` 为模型评估器，`Code` 为代码评估器。
  - `llmConfig` (object)，必填 — 模型评估器的配置。
    - `systemPrompt` (string)，必填，最小 1 个字符 — 系统提示词。
    - `userPrompt` (string) — 用户提示词模板。
    - `model` (string) — 评估使用的模型。
    - `skills` (array of object 或 object 或 object)，最大 8 项 — 评估时可引用的 Skill 列表。
  - `pointsDef` (array of object) — 评分点定义列表。
    - 每一项：
      - `label` (string)，必填，最小 1 个字符 — 显示名称。
      - `note` (string) — 备注。
- 或 `category` 为 `"res"` 或 `"traj"`：
  - `id` (string)，必填，最小 1 个字符 — 评估器编号。
  - `name` (string)，必填，匹配 `^[A-Za-z][A-Za-z0-9_-]{1,63}$` — 评估器名称。
  - `description` (string)，必填，最大 200 个字符 — 评估器说明。
  - `category` (enum)，必填，取值 `"res"`、`"traj"` — 评估类别：`res` 为结果评估，`traj` 为轨迹评估。
  - `status` (enum)，必填，取值 `"draft"`、`"ready"` — 评估器状态。
  - `evaluatorType` (enum)，必填，取值 `"Code"` — 评估器类型：`LLM` 为模型评估器，`Code` 为代码评估器。
  - `codeConfig` (object)，必填 — 代码评估器的配置。
    - `language` (enum)，必填，取值 `"python"`、`"javascript"` — 代码语言：`python` 或 `javascript`。
    - `scoreMode` (enum)，必填，取值 `"0-100"`、`"0-1"`、`"pass-fail"` — 评分模式：`0-100` 百分制，`0-1` 比例，`pass-fail` 通过与否。
    - `sourceCode` (string)，必填，最小 1 个字符 — 评估器的源代码。
  - `pointsDef` (array of object) — 评分点定义列表。
    - 每一项：
      - `label` (string)，必填，最小 1 个字符 — 显示名称。
      - `note` (string) — 备注。

## VersionView（评估器版本视图对象）

```json
{
  "revision": "3",
  "readOnly": true,
  "selected": {
    "id": "1",
    "version": 1,
    "evaluator": {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  },
  "versions": []
}
```

### 属性

- `revision` (string)，必填 — 评估器集合的版本号。
- `readOnly` (boolean)，必填 — 该版本是否只读。
- `selected` (object)，必填 — 是否为当前选中的版本。
  - `id` (string)，必填 — 编号。
  - `version` (integer)，必填，最小 1 — 版本号。
  - `evaluator` ([Evaluator](#evaluator评估器对象))，必填 — 评估器引用，由标识和版本组成。
- `versions` (array of object)，必填 — 历史版本列表。
  - 每一项：
    - `id` (string)，必填 — 版本编号。
    - `version` (integer)，必填，最小 1 — 版本号。
    - `note` (string) — 备注。
- `publishedVersion` (integer)，最小 1 — 当前已发布的版本号；尚未发布时省略。

## Import（评估器导入对象）

```json
{
  "name": "订单路由评测",
  "importToken": "imp-1",
  "files": [
    {
      "path": "/workspace/order-routing",
      "size": 1,
      "text": true
    }
  ]
}
```

### 属性

- `name` (string)，必填 — 导入的评估器名称。
- `importToken` (string)，必填 — 导入令牌，用于查询导入产生的文件。
- `files` (array of object)，必填 — 导入包内的文件列表。
  - 每一项：
    - `path` (string)，必填 — 文件在包内的相对路径。
    - `size` (integer)，必填，最小 0 — 文件大小，单位为字节。
    - `text` (boolean)，必填 — 文件是否为文本文件。

## Files（Skill 文件列表对象）

```json
{
  "files": [
    {
      "path": "/workspace/order-routing",
      "size": 1,
      "text": true
    }
  ],
  "file": {
    "path": "/workspace/order-routing",
    "isText": true,
    "size": 1,
    "content": "检查订单路由规则"
  }
}
```

### 属性

- `files` (array of object)，必填 — Skill 包内的文件列表。
  - 每一项：
    - `path` (string)，必填 — 文件在包内的相对路径。
    - `size` (integer)，必填，最小 0 — 文件大小，单位为字节。
    - `text` (boolean)，必填 — 文件是否为文本文件。
- `file` (object) — 请求路径对应的文件内容；文件过大时省略。
  - `path` (string)，必填 — 文件在包内的相对路径。
  - `isText` (boolean)，必填 — 文件是否为文本文件。
  - `size` (integer)，必填，最小 0 — 文件大小，单位为字节。
  - `content` (string) — 文件内容。
  - `truncated` (boolean) — 内容是否因过大而被截断。

## 端点

### 查看已注册的评估器及其必需输入

`GET /v1/projects/{projectId}/evaluation/evaluators`

查看已注册的评估器及其必需输入。

#### 参数

- `projectId` (string)，路径，必填，最大 128 个字符 — 项目编号。
- `includeBenchmark` (enum)，查询，取值 `"1"` — 传入 1 时同时返回已就绪数据集的官方评估器。
- `includeCustom` (enum)，查询，取值 `"1"` — 传入 1 时同时返回当前工作区调用者已发布的自定义 LLM 评估器。

#### 返回

- `200` — 评估器清单
  返回一个对象，字段如下：
    - `items` (array of object)，必填 — 当前页的记录列表。
      - 每一项：
        - `key` (string)，必填 — 标识键。
        - `version` (string)，必填 — 版本号。
        - `source` (enum)，取值 `"custom"` — 来源。
        - `name` (string) — 名称。
        - `description` (string) — 说明。
        - `required` (array of string)，必填 — 是否必须选用该评估器。
        - `benchmarkDataset` (object) — 关联的 Benchmark 评测集。
          - `id` (string)，必填 — Benchmark 评测集编号。
          - `name` (string)，必填 — 名称。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/evaluators?includeBenchmark=1&includeCustom=1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 读取当前项目的自定义评估器

`GET /v1/projects/{projectId}/evaluation/user-evaluators`

返回本次集合的 ETag 值，置于 revision 字段。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 读取当前项目的自定义评估器
  返回一个 [Collection](#collection评估器集合对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/user-evaluators"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "revision": "3",
  "evaluators": [
    {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  ]
}
```

### 新增或移除自定义评估器

`PUT /v1/projects/{projectId}/evaluation/user-evaluators`

校验 If-Match 后原子保存。新增评估器时直接发布 v1。已有评估器的内容修改走发布入口。移除保留实验引用的冻结版本。当前会话提供所有者。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `If-Match` (string)，请求头，必填，最小 1 个字符 — 基准版本，用于检测并发修改；版本不一致时返回 409。
- 请求体（JSON，必填）：
  - `evaluators` (array of [Evaluator](#evaluator评估器对象))，必填 — 评估器列表。

#### 返回

- `200` — 新增或移除自定义评估器
  返回一个 [Collection](#collection评估器集合对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/evaluation/user-evaluators"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "If-Match: "3""
  -d '{
    "evaluators": [
      {
        "id": "1",
        "name": "order-routing",
        "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
        "category": "res",
        "status": "ready",
        "evaluatorType": "LLM",
        "llmConfig": {
          "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
          "model": "gpt-4o-mini"
        }
      }
    ]
  }'
```

响应：

```json
{
  "revision": "3",
  "evaluators": [
    {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  ]
}
```

### 读取评估器当前版本、历史和内容

`GET /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/versions`

version 为所选历史版本编号；省略读当前版。历史版本不允许编辑。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `evaluatorId` (string)，路径，必填，最小 1 个字符 — 评估器编号。
- `version` (string)，查询，最小 1 个字符 — 所选历史版本编号；省略时读取当前版本。

#### 返回

- `200` — 读取评估器当前版本、历史和内容
  返回一个 [VersionView](#versionview评估器版本视图对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/user-evaluators/ev-1/versions?version=3"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "revision": "3",
  "readOnly": true,
  "selected": {
    "id": "1",
    "version": 1,
    "evaluator": {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  },
  "versions": []
}
```

### 按基准版本发布评估器

`POST /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/publications`

服务端校验版本和 If-Match，在一次写入中更新发布版本及可选目录。旧的未发布 v1 首次发布时保留 v1，其余发布生成下一个版本。已运行实验仍引用原版本。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `evaluatorId` (string)，路径，必填，最小 1 个字符 — 评估器编号。
- `If-Match` (string)，请求头，必填，最小 1 个字符 — 基准版本，用于检测并发修改；版本不一致时返回 409。
- 请求体（JSON，必填）：
  - `evaluator` ([Evaluator](#evaluator评估器对象))，必填 — 评估器引用，由标识和版本组成。
  - `baseVersion` (integer)，必填，最小 1 — 基准版本号，用于检测并发修改。
  - `note` (string)，最大 200 个字符 — 备注。

#### 返回

- `201` — 按基准版本发布评估器
  返回一个 [VersionView](#versionview评估器版本视图对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/user-evaluators/ev-1/publications"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "If-Match: "3""
  -d '{
    "evaluator": {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    },
    "baseVersion": 1,
    "note": "第三个稳定版本"
  }'
```

响应：

```json
{
  "revision": "3",
  "readOnly": true,
  "selected": {
    "id": "1",
    "version": 1,
    "evaluator": {
      "id": "1",
      "name": "order-routing",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "category": "res",
      "status": "ready",
      "evaluatorType": "LLM",
      "llmConfig": {
        "systemPrompt": "你是严格的评审，请按评分点逐项打分。",
        "model": "gpt-4o-mini"
      }
    }
  },
  "versions": []
}
```

### 暂存评估器 Skill 文件夹

`POST /v1/projects/{projectId}/evaluation/user-evaluators/skill-imports`

files 与 paths 顺序一一对应，仅接收同一目录内的文件，包含根 SKILL.md，最多 10 MiB。上传标识绑定项目、工作区与用户，24 小时后过期。保存评估器后固化所选内容快照。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：

#### 返回

- `201` — 暂存评估器 Skill 文件夹
  返回一个 [Import](#import评估器导入对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/user-evaluators/skill-imports"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "订单路由评测",
  "importToken": "imp-1",
  "files": [
    {
      "path": "/workspace/order-routing",
      "size": 1,
      "text": true
    }
  ]
}
```

### 查看暂存 Skill 文件

`GET /v1/projects/{projectId}/evaluation/user-evaluators/skill-imports/{importToken}/files`

查看暂存 Skill 文件。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `importToken` (string)，路径，必填，最小 1 个字符 — 导入令牌，由导入接口返回。
- `path` (string)，查询，最小 1 个字符 — Skill 包内文件的相对路径。

#### 返回

- `200` — 查看暂存 Skill 文件
  返回一个 [Files](#filesskill-文件列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/user-evaluators/skill-imports/imp-1/files?path=SKILL.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "files": [
    {
      "path": "/workspace/order-routing",
      "size": 1,
      "text": true
    }
  ],
  "file": {
    "path": "/workspace/order-routing",
    "isText": true,
    "size": 1,
    "content": "检查订单路由规则"
  }
}
```

### 查看固定版本的 Skill 文件

`GET /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/skills/{name}/files`

所选评估器版本的文件快照；具体文件仅允许包内相对路径。

联调模式：默认保存为真实项目用户目录；EVALUATION_CUSTOM_EVALUATOR_MOCK=1 可显式选择隔离联调实例。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `evaluatorId` (string)，路径，必填，最小 1 个字符 — 评估器编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (string)，查询，最小 1 个字符 — Skill 快照的版本；省略时读取当前版本。
- `path` (string)，查询，最小 1 个字符 — Skill 包内文件的相对路径。

#### 返回

- `200` — 查看固定版本的 Skill 文件
  返回一个 [Files](#filesskill-文件列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/user-evaluators/ev-1/skills/order-routing/files?version=3&path=SKILL.md"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "files": [
    {
      "path": "/workspace/order-routing",
      "size": 1,
      "text": true
    }
  ],
  "file": {
    "path": "/workspace/order-routing",
    "isText": true,
    "size": 1,
    "content": "检查订单路由规则"
  }
}
```
