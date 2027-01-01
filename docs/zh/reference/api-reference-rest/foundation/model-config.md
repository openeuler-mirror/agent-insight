# 模型配置

## ModelSettings（模型设置对象）

```json
{
  "configs": [
    {
      "id": "model-config-1",
      "name": "默认模型",
      "provider": "openai",
      "model": "gpt-4o-mini",
      "protocol": "openai-compatible",
      "testTimeoutMs": 60000,
      "credentialConfigured": true
    }
  ],
  "activeConfigId": "model-config-1",
  "searchProvider": "tavily",
  "searchCredentialConfigured": true
}
```

### 属性

- `configs` (array of [ModelSummary](#modelsummary模型摘要对象))，必填 — 已保存的模型配置列表。
- `activeConfigId` (string)，必填，可为 null — 当前默认模型的配置编号；没有时为 `null`。
- `searchProvider` (enum)，必填，取值 `"none"`、`"tavily"` — 联网搜索供应商：`none` 未启用，`tavily` 表示 Tavily。
- `searchCredentialConfigured` (boolean)，必填 — 是否已保存联网搜索的凭据。

## ModelSummary（模型摘要对象）

```json
{
  "id": "model-config-1",
  "name": "默认模型",
  "provider": "openai",
  "model": "gpt-4o-mini",
  "protocol": "openai-compatible",
  "testTimeoutMs": 60000,
  "credentialConfigured": true
}
```

### 属性

- `id` (string)，必填 — 配置编号。
- `name` (string)，必填 — 配置名称。
- `provider` (string)，必填 — 供应商标识。
- `model` (string) — 模型名称。
- `baseUrl` (string)，format uri — 仅在当前用户的 registry 视图提供已校验的服务地址。地址不含用户信息、查询参数或片段。
- `credentialConfigured` (boolean)，必填 — 已保存凭据。连通性由单独的连接测试提供。
- `apiKeyConfigured` (boolean) — 仅在当前用户的 registry 视图提供 API Key 是否已保存。
- `customHeaderCount` (integer)，最小 0 — 仅在当前用户的 registry 视图提供自定义请求头条数。保存的请求头无法读取时省略。
- `protocol` (enum)，取值 `"openai-compatible"`、`"anthropic"` — 接口协议：`openai-compatible` 表示 OpenAI 兼容接口，`anthropic` 表示 Anthropic 接口。
- `maxTokens` (integer)，范围 1 到 32768 — 仅自定义模型可设置。与调用方指定的上限取较小值。保存时省略即清除，未指定时由 OpenAI 兼容服务决定，Anthropic Messages 默认 16384。
- `testTimeoutMs` (integer)，范围 10000 到 300000 — 连接测试的超时时间，单位为毫秒。

## ModelRegistration（模型登记请求对象）

```json
{
  "name": "默认模型",
  "provider": "openai",
  "model": "gpt-4o-mini",
  "protocol": "openai-compatible",
  "testTimeoutMs": 60000
}
```

### 属性

- `name` (string)，必填，范围 1 到 120 个字符 — 配置名称。
- `provider` (string)，必填，范围 1 到 100 个字符 — 供应商标识。
- `model` (string)，必填，范围 1 到 200 个字符 — 模型名称。
- `protocol` (enum)，必填，取值 `"openai-compatible"`、`"anthropic"` — 接口协议：`openai-compatible` 表示 OpenAI 兼容接口，`anthropic` 表示 Anthropic 接口。
- `maxOutputTokens` (integer)，范围 1 到 32768 — 仅用于兼容旧客户端。服务端忽略此字段，不保存该值，也不用于限制模型输出。
- `maxTokens` (integer)，范围 1 到 32768 — 仅自定义模型可设置。与调用方指定的上限取较小值。保存时省略即清除，未指定时由 OpenAI 兼容服务决定，Anthropic Messages 默认 16384。
- `testTimeoutMs` (integer)，必填，范围 10000 到 300000 — 连接测试的超时时间，单位为毫秒。
- `baseUrl` (string)，format uri，匹配 `^https?://`，最大 2000 个字符 — HTTP(S) 服务地址。原供应商编辑时省略沿用，创建或更换供应商时省略使用供应商默认值。禁止 URL 中的用户名、密码或片段。
- `apiKey` (string)，范围 1 到 16384 个字符，可为 null — 只写。省略保留现有凭据，null 清除，文本设置或替换。
- `headers` (object，值为 string)，可为 null — 只写。省略保留现有请求头，null 清除，对象整体替换。服务器验证请求头名称并拒绝传输层保留字段及重复名称。

## ModelSettingsChange（模型设置变更请求对象）

```json
{
  "action": "saveModel",
  "configId": "model-config-1",
  "config": {
    "name": "默认模型",
    "provider": "openai",
    "model": "gpt-4o-mini",
    "protocol": "openai-compatible",
    "testTimeoutMs": 60000
  }
}
```

### 属性

- `action` 为 `"saveModel"`：
  - `action` (enum)，必填，取值 `"saveModel"` — 操作类型，固定为 `saveModel`，表示新增或编辑模型配置。
  - `configId` (string)，最小 1 个字符 — 要编辑的配置编号；新增配置时省略。
  - `config` ([ModelRegistration](#modelregistration模型登记请求对象))，必填
- 或 `action` 为 `"activateModel"` 或 `"deleteModel"`：
  - `action` (enum)，必填，取值 `"activateModel"`、`"deleteModel"` — 操作类型：`activateModel` 设为默认模型，`deleteModel` 删除配置。
  - `configId` (string)，必填，最小 1 个字符 — 配置编号。
- 或 `action` 为 `"setSearch"`：
  - `action` (enum)，必填，取值 `"setSearch"` — 操作类型，固定为 `setSearch`，表示修改联网搜索设置。
  - `provider` (enum)，必填，取值 `"none"`、`"tavily"` — 联网搜索供应商：`none` 未启用，`tavily` 表示 Tavily。
  - `apiKey` (string)，范围 1 到 16384 个字符，可为 null — 只写。省略保留现有凭据，null 清除，文本设置或替换。

## ModelConnectionInput（模型连接参数对象）

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "protocol": "openai-compatible",
  "testTimeoutMs": 60000
}
```

### 属性

- `provider` (string)，必填，范围 1 到 100 个字符 — 供应商标识。
- `model` (string)，必填，范围 1 到 200 个字符 — 模型名称。
- `protocol` (enum)，必填，取值 `"openai-compatible"`、`"anthropic"` — 接口协议：`openai-compatible` 表示 OpenAI 兼容接口，`anthropic` 表示 Anthropic 接口。
- `maxOutputTokens` (integer)，范围 1 到 32768 — 仅用于兼容旧客户端。服务端忽略此字段，不保存该值，也不用于限制模型输出。
- `maxTokens` (integer)，范围 1 到 32768 — 仅自定义模型可设置。与调用方指定的上限取较小值。保存时省略即清除，未指定时由 OpenAI 兼容服务决定，Anthropic Messages 默认 16384。
- `testTimeoutMs` (integer)，必填，范围 10000 到 300000 — 连接测试的超时时间，单位为毫秒。
- `baseUrl` (string)，format uri，匹配 `^https?://`，最大 2000 个字符 — HTTP(S) 服务地址。原供应商编辑时省略沿用，创建或更换供应商时省略使用供应商默认值。禁止 URL 中的用户名、密码或片段。
- `apiKey` (string)，范围 1 到 16384 个字符，可为 null — 只写。省略保留现有凭据，null 清除，文本设置或替换。
- `headers` (object，值为 string)，可为 null — 只写。省略保留现有请求头，null 清除，对象整体替换。服务器验证请求头名称并拒绝传输层保留字段及重复名称。

## ModelConnectionResult（模型连接测试结果对象）

```json
{
  "success": true,
  "elapsedMs": 420,
  "timeoutMs": 60000
}
```

### 属性

- `success` (enum)，必填，取值 `true` — 连接结果，固定为 `true`。
- `elapsedMs` (integer)，必填，最小 0 — 测试耗时，单位为毫秒。
- `timeoutMs` (integer)，必填，范围 10000 到 300000 — 本次测试使用的超时时间，单位为毫秒。

## TestModelConnection（模型连接测试请求对象）

```json
{
  "configId": "model-config-1"
}
```

### 属性

- 情况 1：
  - `configId` (string)，必填，最小 1 个字符 — 要测试的已保存模型的配置编号。
- 或 包含 `config`：
  - `configId` (string)，最小 1 个字符 — 要测试的配置编号，`config` 中的参数覆盖已保存的值。
  - `config` ([ModelConnectionInput](#modelconnectioninput模型连接参数对象))，必填

## 端点

### 查询模型配置

`GET /v1/projects/{projectId}/platform/model-config`

依项目及已认证调用者读取模型注册和搜索配置摘要。返回凭据配置状态，服务端保管密钥、认证请求头和连接配置。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `view` (enum)，查询，取值 `"registry"` — registry 允许调用者在自己的模型注册面板读取不含身份验证信息的服务地址。

#### 返回

- `200` — 模型注册和搜索配置摘要
  返回一个 [ModelSettings](#modelsettings模型设置对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/platform/model-config?view=registry"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "configs": [
    {
      "id": "model-config-1",
      "name": "默认模型",
      "provider": "openai",
      "model": "gpt-4o-mini",
      "protocol": "openai-compatible",
      "testTimeoutMs": 60000,
      "credentialConfigured": true
    }
  ],
  "activeConfigId": "model-config-1",
  "searchProvider": "tavily",
  "searchCredentialConfigured": true
}
```

### 管理模型配置

`POST /v1/projects/{projectId}/platform/model-config`

按操作只写对应配置。账号从会话解析。读取和写入响应只提供凭据是否存在，不返回服务地址、密钥或请求头。删除默认模型时选取首个可用的已保存模型，没有剩余模型时返回 null。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[ModelSettingsChange](#modelsettingschange模型设置变更请求对象)，属性见上文。

#### 返回

- `200` — 更新后的设置摘要
  返回一个 [ModelSettings](#modelsettings模型设置对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/model-config"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "action": "saveModel",
    "configId": "model-config-1",
    "config": {
      "name": "默认模型",
      "provider": "openai",
      "model": "gpt-4o-mini",
      "protocol": "openai-compatible",
      "testTimeoutMs": 60000
    }
  }'
```

响应：

```json
{
  "configs": [
    {
      "id": "model-config-1",
      "name": "默认模型",
      "provider": "openai",
      "model": "gpt-4o-mini",
      "protocol": "openai-compatible",
      "testTimeoutMs": 60000,
      "credentialConfigured": true
    }
  ],
  "activeConfigId": "model-config-1",
  "searchProvider": "tavily",
  "searchCredentialConfigured": true
}
```

### 测试已保存的模型或表单中的连接参数

`POST /v1/projects/{projectId}/platform/model-config/test`

仅从认证账号的项目配置查找 configId。表单传的参数覆盖已保存值，当目标地址、供应商和协议均保持一致时，省略密钥和请求头则沿用存量。目标变化时只使用新请求提供的凭据。达到连接测试时限时，返回 MODEL_CONNECTION_TIMEOUT；其他无效上游响应使用 MODEL_CONNECTION_FAILED。错误响应不含密钥、请求头值或原始上游响应。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：[TestModelConnection](#testmodelconnection模型连接测试请求对象)，属性见上文。

#### 返回

- `200` — 连通并返回计时
  返回一个 [ModelConnectionResult](#modelconnectionresult模型连接测试结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/model-config/test"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "configId": "model-config-1"
  }'
```

响应：

```json
{
  "success": true,
  "elapsedMs": 420,
  "timeoutMs": 60000
}
```
