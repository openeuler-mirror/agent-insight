# 个人引导

## QuickstartGuideState（引导进度对象）

```json
{
  "guideDisabled": false,
  "currentStep": 2,
  "completedSteps": [
    "create-project",
    "install-client"
  ],
  "skippedSteps": [],
  "lastShownAt": "2026-05-12T09:00:00.000Z",
  "dismissedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `guideDisabled` (boolean)，必填 — 是否已永久关闭引导。
- `currentStep` (integer)，必填，最小 0 — 当前步骤的序号，从 0 开始。
- `completedSteps` (array of string)，必填 — 已完成的步骤标识列表。
- `skippedSteps` (array of string)，必填 — 已跳过的步骤标识列表。
- `lastShownAt` (string)，必填，format date-time，可为 null — 最近一次显示引导的时间；从未显示时为 `null`。
- `dismissedAt` (string)，必填，format date-time，可为 null — 用户关闭引导浮层的时间；未关闭时为 `null`。

## QuickstartGuideUpdate（引导进度更新请求对象）

```json
{
  "currentStep": 2,
  "completedSteps": [
    "create-project",
    "install-client"
  ]
}
```

### 属性

- `guideDisabled` (boolean) — 是否已永久关闭引导。
- `currentStep` (integer)，最小 0 — 当前步骤的序号，从 0 开始。
- `completedSteps` (array of string) — 已完成的步骤标识列表。
- `skippedSteps` (array of string) — 已跳过的步骤标识列表。
- `lastShownAt` (string)，format date-time，可为 null — 最近一次显示引导的时间；从未显示时为 `null`。
- `dismissedAt` (string)，format date-time，可为 null — 用户关闭引导浮层的时间；未关闭时为 `null`。

## 端点

### 读取当前用户的引导进度

`GET /v1/platform/guide`

按项目和认证主体保存进度，同一用户可从不同平台实例读回。

#### 返回

- `200` — 当前引导状态
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个 [QuickstartGuideState](#quickstartguidestate引导进度对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/guide"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "guideDisabled": false,
  "currentStep": 2,
  "completedSteps": [
    "create-project",
    "install-client"
  ],
  "skippedSteps": [],
  "lastShownAt": "2026-05-12T09:00:00.000Z",
  "dismissedAt": "2026-05-12T09:10:00.000Z"
}
```

### 更新个人引导的步骤、完成状态或显示偏好

`POST /v1/platform/guide`

按项目和认证主体保存进度，同一用户可从不同平台实例读回。

#### 参数

- 请求体（JSON，必填）：[QuickstartGuideUpdate](#quickstartguideupdate引导进度更新请求对象)，属性见上文。

#### 返回

- `200` — 更新后的个人引导状态
  - 响应头 `Cache-Control` (enum)，取值 `"no-store"`
  返回一个 [QuickstartGuideState](#quickstartguidestate引导进度对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/guide"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "currentStep": 2,
    "completedSteps": [
      "create-project",
      "install-client"
    ]
  }'
```

响应：

```json
{
  "guideDisabled": false,
  "currentStep": 2,
  "completedSteps": [
    "create-project",
    "install-client"
  ],
  "skippedSteps": [],
  "lastShownAt": "2026-05-12T09:00:00.000Z",
  "dismissedAt": "2026-05-12T09:10:00.000Z"
}
```
