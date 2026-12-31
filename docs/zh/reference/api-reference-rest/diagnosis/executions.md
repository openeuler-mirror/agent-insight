# 诊断候选执行

列出可作为诊断输入的执行。返回的执行对象由观测模块定义，本页仅说明端点的参数与调用方式。

## 端点

### 列出诊断候选执行

`GET /v1/projects/{projectId}/diagnosis/executions`

按项目与调用者权限列出可作为诊断输入的候选执行，支持按执行编号、任务编号、Skill、时间范围、标签、框架、状态与诊断筛选条件过滤，并通过 page 或 cursor 分页返回执行记录与总数。返回字段随 fields 与 view 参数变化。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `fields` (enum)，查询，取值 `"light"` — `light`，返回轻量字段。
- `executionId` (string)，查询，最小 1 个字符 — 执行编号。
- `taskId` (string)，查询，最小 1 个字符 — 任务编号。
- `skill` (string)，查询，最小 1 个字符 — Skill 名称。
- `page` (integer)，查询，最小 1 — 从 1 开始的页码，与 cursor 互斥。
- `cursor` (string)，查询，最小 1 个字符 — 上一次响应返回的 `nextCursor`。`diagnosis=unreviewed` 时，游标绑定首页的诊断成员版本，诊断状态变化不会导致后续页失效。翻页时应保持其他筛选条件不变；需获取新快照时省略 `cursor`。
- `traceId` (string)，查询，最小 1 个字符 — 与 Canonical Trace 关联的根执行查询。
- `query` (string)，查询，最大 300 个字符 — 搜索任务标识、输入摘要和执行标识。
- `timeFrom` (string)，查询，format date-time — 执行开始时间下界，包含边界。
- `timeTo` (string)，查询，format date-time — 执行开始时间上界，不含边界。
- `tagIds` (string)，查询，最大 1500 个字符 — 逗号分隔的版本或业务标签编号。必须包含所选标签。
- `framework` (string)，查询，最大 300 个字符 — 框架或平台。
- `agentName` (string)，查询，最大 300 个字符 — Agent 名称。
- `sourceKind` (string)，查询，最大 300 个字符 — 上报来源类型。
- `traceUser` (string)，查询，最大 300 个字符 — Trace 记录中的上报用户，用于过滤调用者本就有权看到的数据。
- `ownership` (enum)，查询，取值 `"user"`、`"system"` — 执行归属。
- `scope` (enum)，查询，取值 `"main"`、`"subagent"`、`"all"` — 筛选主 Agent 或子 Agent。all 包含两种层级。
- `status` (enum)，查询，取值 `"running"`、`"success"`、`"failed"`、`"interrupted"`、`"timed_out"` — Trace 执行状态。
- `anomaly` (enum)，查询，取值 `"abnormal"`、`"detecting"`、`"normal"` — 可靠性异常类型。
- `sort` (enum)，查询，取值 `"agent"`、`"status"`、`"tokens"`、`"timestamp"` — 排序字段。默认 timestamp。
- `dir` (enum)，查询，取值 `"asc"`、`"desc"` — 排序方向。默认 desc。
- `filters` (array of `TraceFilterClause`)，查询，json 编码 — JSON 高级过滤器。按 AND 组合，字段、运算符和取值类型须符合列定义。
- `view` (enum)，查询，取值 `"experiment"` — 用于选实验 Trace，补充执行结果和当前可读取的 Trace 版本。
- `model` (string)，查询，最小 1 个字符 — 按执行模型筛选。
- `ok` (boolean)，查询 — 按记录中的执行健康状态筛选。
- `diagnosis` (enum)，查询，取值 `"all"`、`"unreviewed"`，默认 `"all"` — 默认 `all`。`unreviewed` 排除当前身份已有待处理、运行中或成功诊断任务的执行；诊断失败、已取消或报告已退役的执行不排除。

#### 返回

- `200` — 返回有权访问的执行记录和总数：先按诊断筛选条件过滤，再分页。
  返回一个对象，字段如下：
    - `items` (array of `ObservedExecution`（定义见观测契约 `observation/fault-history.openapi.json`）)，必填 — 当前页的执行。每行必须包含 `executionId`、`timestamp` 和 `status`，并按筛选条件附带 `traceId`、`agentName`、`traceStatus`、`tokens` 等字段。
    - `total` (integer)，必填，最小 0 — 过滤后的总数，分页前计算。
    - `nextCursor` (string) — 下一页的游标。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 查询参数无效。
  - `401` — 需要提供有效的认证凭据。
  - `403` — 当前调用者无权访问该项目的资源。
  - `503` — 存储暂不可用。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/executions?page=1&status=failed&diagnosis=unreviewed"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "executionId": "execution-1",
      "timestamp": "2026-12-29T03:20:56.000Z",
      "status": "failed",
      "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
      "agentName": "order-assistant",
      "traceStatus": "failed"
    }
  ],
  "total": 1
}
```
