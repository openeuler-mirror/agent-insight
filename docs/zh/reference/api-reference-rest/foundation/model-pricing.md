# 模型单价

## ModelPrice（模型单价项对象）

各项单价按百万 Token 计价，上下文窗口用 Token 数表示。

```json
{
  "inputTokenPrice": 0.15,
  "outputTokenPrice": 0.6,
  "cacheReadInputTokenPrice": 0.075,
  "cacheCreationInputTokenPrice": 0.1875,
  "contextWindow": 128000,
  "key": "gpt-4o-mini"
}
```

### 属性

- `key` (string)，必填 — 模型名或模型名前缀
- `inputTokenPrice` (number)，必填，最小 0 — 输入 Token 的单价。
- `outputTokenPrice` (number)，必填，最小 0 — 输出 Token 的单价。
- `cacheReadInputTokenPrice` (number)，必填，最小 0，可为 null — 读取缓存输入 Token 的单价；未设置时为 `null`。
- `cacheCreationInputTokenPrice` (number)，必填，最小 0，可为 null — 写入缓存输入 Token 的单价；未设置时为 `null`。
- `contextWindow` (integer)，必填，最小 1，可为 null — 模型的上下文窗口大小；未知时为 `null`。

## ModelPricing（模型单价对象）

```json
{
  "currency": "CNY",
  "builtin": [
    {
      "inputTokenPrice": 0.15,
      "outputTokenPrice": 0.6,
      "cacheReadInputTokenPrice": 0.075,
      "cacheCreationInputTokenPrice": 0.1875,
      "contextWindow": 128000,
      "key": "gpt-4o"
    }
  ],
  "custom": [
    {
      "inputTokenPrice": 0.15,
      "outputTokenPrice": 0.6,
      "cacheReadInputTokenPrice": 0.075,
      "cacheCreationInputTokenPrice": 0.1875,
      "contextWindow": 128000,
      "key": "gpt-4o-mini"
    }
  ],
  "observed": [
    {
      "model": "gpt-4o-mini",
      "hasPricing": true,
      "source": "custom"
    }
  ],
  "isAdmin": true
}
```

### 属性

- `currency` (string)，必填 — 单价使用的货币单位。
- `builtin` (array of [ModelPrice](#modelprice模型单价项对象))，必填 — 内置单价列表。
- `custom` (array of [ModelPrice](#modelprice模型单价项对象))，必填 — 自定义单价列表。
- `observed` (array of [ObservedModel](#observedmodel观测到的模型对象))，必填 — 调用者有权查看的已观测模型及其单价匹配情况。
- `isAdmin` (boolean)，必填 — 当前认证调用者可管理平台单价。

## ObservedModel（观测到的模型对象）

```json
{
  "model": "gpt-4o-mini",
  "hasPricing": true,
  "source": "custom"
}
```

### 属性

- `model` (string)，必填 — 模型名称。
- `hasPricing` (boolean)，必填 — 是否已匹配到单价。
- `source` (enum)，必填，取值 `"default"`、`"custom"`、`null`，可为 null — 单价来源：`default` 内置，`custom` 自定义；未匹配时为 `null`。

## 端点

### 查询modelconfig单价配置

`GET /v1/platform/modelconfig/pricing`

读取平台模型单价和调用者有权查看的已观测模型。单价用于成本计算。

#### 返回

- `200` — 内置、自定义单价和模型匹配状态
  返回一个 [ModelPricing](#modelpricing模型单价对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/modelconfig/pricing"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "currency": "CNY",
  "builtin": [
    {
      "inputTokenPrice": 0.15,
      "outputTokenPrice": 0.6,
      "cacheReadInputTokenPrice": 0.075,
      "cacheCreationInputTokenPrice": 0.1875,
      "contextWindow": 128000,
      "key": "gpt-4o"
    }
  ],
  "custom": [
    {
      "inputTokenPrice": 0.15,
      "outputTokenPrice": 0.6,
      "cacheReadInputTokenPrice": 0.075,
      "cacheCreationInputTokenPrice": 0.1875,
      "contextWindow": 128000,
      "key": "gpt-4o-mini"
    }
  ],
  "observed": [
    {
      "model": "gpt-4o-mini",
      "hasPricing": true,
      "source": "custom"
    }
  ],
  "isAdmin": true
}
```

### 管理员批量替换自定义模型单价

`PUT /v1/platform/modelconfig/pricing`

内置单价保留。模型匹配规则均须唯一，货币单位沿用平台读接口。

#### 参数

- 请求体（JSON，必填）：
  - `custom` (object，值为 `ModelPriceInput`)，必填 — 以模型匹配规则为键的完整自定义单价集。空对象清除自定义项。
    - 每一项：
      - `inputTokenPrice` (number)，必填，最小 0
      - `outputTokenPrice` (number)，必填，最小 0
      - `cacheReadInputTokenPrice` (number)，最小 0，可为 null
      - `cacheCreationInputTokenPrice` (number)，最小 0，可为 null
      - `contextWindow` (integer)，最小 1，可为 null

#### 返回

- `200` — 更新成功及自定义条数
  返回一个对象，字段如下：
    - `ok` (enum)，必填，取值 `true` — 更新结果，固定为 `true`。
    - `count` (integer)，必填，最小 0 — 保存的自定义单价条数。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `403` — 分类错误及日志定位编号

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/platform/modelconfig/pricing"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "custom": {
      "gpt-4o-mini": {
        "inputTokenPrice": 0.15,
        "outputTokenPrice": 0.6,
        "cacheReadInputTokenPrice": 0.075,
        "cacheCreationInputTokenPrice": 0.1875,
        "contextWindow": 128000
      }
    }
  }'
```

响应：

```json
{
  "ok": true,
  "count": 1
}
```
