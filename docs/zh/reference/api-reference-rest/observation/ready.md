# 数据就绪检查

## 端点

### 检查平台数据依赖就绪状态

`GET /ready`

检查平台数据依赖就绪状态。

#### 返回

- `200` — 两类数据库及探测所需表可访问。
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ready"` — 就绪状态，固定为 `ready`。
    - `instanceId` (string)，必填 — 当前实例的标识。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `503` — 至少一种数据库或所需表不可用。返回可追踪的错误码。

#### 示例

```sh
curl "https://<平台地址>/ready"
```

响应：

```json
{
  "status": "ready",
  "instanceId": "instance-1"
}
```
