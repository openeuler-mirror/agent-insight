# 发布与企业同步

发布接口把生成会话中的 Skill 文件保存为某个 Skill 的新版本。企业同步接口读取项目绑定的企业 Skill 源的配置与状态，并触发一次同步；同步凭据由服务端确定，不通过接口传递。

## EnterpriseSyncStatus（企业同步状态对象）

```json
{
  "enabled": true,
  "isSyncing": false,
  "lastResult": {
    "totalSkills": 2,
    "successCount": 1,
    "failedCount": 1,
    "results": [
      {
        "skillName": "order-routing",
        "success": true,
        "version": 3
      },
      {
        "skillName": "invoice-check",
        "success": false,
        "error": {
          "code": "UPSTREAM_UNAVAILABLE",
          "message": "企业 Skill 仓库暂时不可用。",
          "error_id": "err-5f2c",
          "request_id": "req-9a1b",
          "retryable": true
        }
      }
    ]
  }
}
```

### 属性

- `enabled` (boolean)，必填 — 是否已启用企业 Skill 同步。
- `isSyncing` (boolean)，必填 — 当前是否正在同步。
- `lastResult` ([EnterpriseSyncResult](#enterprisesyncresult企业同步结果对象)) — 最近一次同步的结果；尚未同步过时省略。

## EnterpriseSyncResult（企业同步结果对象）

```json
{
  "totalSkills": 2,
  "successCount": 1,
  "failedCount": 1,
  "results": [
    {
      "skillName": "order-routing",
      "success": true,
      "version": 3
    },
    {
      "skillName": "invoice-check",
      "success": false,
      "error": {
        "code": "UPSTREAM_UNAVAILABLE",
        "message": "企业 Skill 仓库暂时不可用。",
        "error_id": "err-5f2c",
        "request_id": "req-9a1b",
        "retryable": true
      }
    }
  ]
}
```

### 属性

- `totalSkills` (integer)，必填，最小 0 — 本次同步涉及的 Skill 总数。
- `successCount` (integer)，必填，最小 0 — 同步成功的 Skill 数量。
- `failedCount` (integer)，必填，最小 0 — 同步失败的 Skill 数量。
- `results` (array of object)，必填 — 每个 Skill 的同步结果。
  - 每一项：
    - `skillName` (string)，必填，最小 1 个字符 — Skill 名称。
    - `success` (boolean)，必填 — 该 Skill 是否同步成功。
    - `version` (integer)，最小 0 — 同步后的版本号；同步失败时省略。
    - `error` ([ApiError](../conventions.md#apierror错误对象)) — 同步失败的原因；同步成功时省略。

## 端点

### 发布生成的 Skill

`POST /v1/projects/{projectId}/optimization/skills/publish`

将指定生成会话中生成的 Skill 文件发布为正式版本。会话对应新 Skill 时创建该 Skill，否则为已有 Skill 创建新版本。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `sessionId` (string)，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `200` — 将生成会话中的 Skill 文件发布为新版本
  返回一个对象：`skill` (object)，`version` (object)，`isNewSkill` (boolean)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/publish"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "sessionId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  }'
```

响应：

```json
{
  "skill": {
    "name": "order-routing"
  },
  "version": {
    "version": 5
  },
  "isNewSkill": false
}
```

### 读取企业同步状态

`GET /v1/projects/{projectId}/optimization/skills/sync-enterprise`

读取当前项目的企业 Skill 同步状态，以及最近一次同步的结果。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；读取工作区中的示例企业库导入状态。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 读取当前项目的企业同步配置与状态
  返回一个 [EnterpriseSyncStatus](#enterprisesyncstatus企业同步状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skills/sync-enterprise"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "enabled": true,
  "isSyncing": false,
  "lastResult": {
    "totalSkills": 2,
    "successCount": 1,
    "failedCount": 1,
    "results": [
      {
        "skillName": "order-routing",
        "success": true,
        "version": 3
      },
      {
        "skillName": "invoice-check",
        "success": false,
        "error": {
          "code": "UPSTREAM_UNAVAILABLE",
          "message": "企业 Skill 仓库暂时不可用。",
          "error_id": "err-5f2c",
          "request_id": "req-9a1b",
          "retryable": true
        }
      }
    ]
  }
}
```

### 同步企业 Skill

`POST /v1/projects/{projectId}/optimization/skills/sync-enterprise`

立即同步项目绑定的企业 Skill，返回每个 Skill 的同步结果。访问凭据由服务端配置决定，不通过接口传递。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；导入固定示例并读回版本，重复导入复用同一份内容，不请求外部服务。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。

#### 返回

- `200` — 同步项目绑定的企业 Skill；凭据由服务端确定
  返回一个 [EnterpriseSyncResult](#enterprisesyncresult企业同步结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skills/sync-enterprise"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "totalSkills": 2,
  "successCount": 1,
  "failedCount": 1,
  "results": [
    {
      "skillName": "order-routing",
      "success": true,
      "version": 3
    },
    {
      "skillName": "invoice-check",
      "success": false,
      "error": {
        "code": "UPSTREAM_UNAVAILABLE",
        "message": "企业 Skill 仓库暂时不可用。",
        "error_id": "err-5f2c",
        "request_id": "req-9a1b",
        "retryable": true
      }
    }
  ]
}
```
