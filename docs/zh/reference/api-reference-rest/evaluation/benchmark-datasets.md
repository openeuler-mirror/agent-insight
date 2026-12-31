# Benchmark 题集目录

## 端点

### 列出支持评测的数据集及导入状态

`GET /v1/projects/{projectId}/evaluation/benchmark/dataset-catalog`

列出支持评测的数据集及导入状态。

#### 参数

- `projectId` (string)，路径，必填 — 项目编号。

#### 返回

- `200` — 当前项目可选择的目录及本地状态。
  返回一个对象，字段如下：
    - `items` (array of object)，必填 — 当前页的记录列表。
      - 每一项：
        - `id` (string)，必填 — 编号。
        - `name` (string)，必填 — 名称。
        - `state` (enum)，必填，取值 `"available"`、`"importing"`、`"retrying"`、`"ready"`、`"unavailable"` — 状态。
        - `datasetId` (string) — 评测集编号。
        - `caseCount` (integer)，最小 1 — 用例数量。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/benchmark/dataset-catalog"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 将已配置题集加入导入队列

`POST /v1/projects/{projectId}/evaluation/benchmark/dataset-catalog/{id}/import`

将已配置题集加入导入队列。

#### 参数

- `projectId` (string)，路径，必填 — 项目编号。
- `id` (string)，路径，必填，匹配 `^[a-z0-9_-]{1,128}$` — Benchmark 题集标识。

#### 返回

- `202` — 已经登记。重复请求复用同一个项目内的导入状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 目录没有该题集。
  - `409` — 相同题集标识绑定了不同来源。
