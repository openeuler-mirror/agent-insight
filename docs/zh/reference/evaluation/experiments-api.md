---
title: "实验 HTTP 接口"
description: "普通实验的创建、启动、查询、重命名及取消删除约定。"
keywords: ["Agent Insight", "实验接口", "评测任务", "异步执行"]
changefreq: "monthly"
---

本页覆盖普通实验的常用调用及异步语义。Benchmark、Skill、LLM 对比实验走同一平台的不同分支，不能假定请求和响应完全相同；界面操作见[实验指南](../../how-to/evaluation/experiments.md)。用户解析见 [HTTP 接口与用户身份](../platform/http-api.md)。

## 查询

| 接口 | 参数与响应 |
| --- | --- |
| `GET /api/experiments` | 查询 `limit`（默认 `20`，范围 `1`～`100`）、`offset`（默认 `0`）、可选 `skillName`；返回 `{ items, total, limit, offset }`。普通列表排除逻辑删除、草稿及若干 Skill 专属 scope |
| `GET /api/experiments/agents` | 返回 `{ agents, traceGenerationDiagnostics }`。Storage Core 按 Agent 和框架聚合当前账号可访问的主 Trace。历史聚合失败时仍返回在线客户端候选，并带 `HISTORICAL_TRACE_UNAVAILABLE` 诊断。 |
| `GET /api/experiments/:id` | 返回实验详情，包含 Case、评估结果和阶段信息；返回字段会按实验类别变化，不应复用列表 item 类型解析所有详情 |
| `GET /api/experiments/cancellations` | 返回当前用户最多 100 条 `pending` 取消记录：`{ cancellations }`，不是全部历史取消列表 |

列表 item 的 `agentName` 保留原有 Agent 标识语义，新增可选展示字段 `agentLabel`，读取自 `configSnapshotJson.agentLabel`。通用实验向导创建 JiuwenSwarm 实验时通过 `configSnapshot.agentLabel` 保存完整名称与平台，供列表和详情展示；详情页面读取详情接口已有的 `configSnapshot.agentLabel`，详情和复用配置中的 `agentName` 仍为 Agent 标识。该名称不用于调度或 Trace 匹配，同配置实验保留该快照。缺少、为空或类型无效的名称快照不返回列表字段 `agentLabel`，列表和详情回退显示 `agentName`；实验列表与普通单组实验详情查询不依赖当前客户端 Agent 目录。

调用时携带当前账号 Key，服务端由 Key 解析身份；`user` 参数仅用于核对，不能覆盖认证账号。普通列表和详情在身份缺失或不匹配时返回 `401`；创建、运行、追加 Case 和重试等分支沿用各自的身份错误响应。未指定资产版本的旧请求同样需要认证。

实验详情中的执行进度通过只读事务获取一致性快照。单次事务最长 30 秒，两次尝试共享 35 秒等待预算；仅 `P1008/P2028/P2034` 最多重新读取一次，重读会记录错误码及耗时。读取仅选择必要字段，持续失败仍返回错误，不重跑 Agent 或评估任务，也不改写实验记录。

### JiuwenSwarm 企业 Agent 的候选 Trace

`GET /api/experiments/agents` 保留企业候选的 `jiuwen-ee-<hash>` 标识及独立执行目标，按映射名称统计历史主 Trace 数量。同一候选的多个客户端不会重复累加数量。

`GET /api/experiments/traces?agent=jiuwen-ee-<hash>` 从当前用户未解绑客户端的能力目录中解析 `agentCatalog[].traceAgentName`，通过 Storage Core 按当前登录账号、映射名称及 `framework=jiuwenswarm` 读取主 Trace，再应用时间、搜索、模型、标签和分页条件。普通 Agent 继续按原标识匹配。追加 Case、监听和 LLM 对比配对复用该解析。对比实验创建、复用配置、详情和重扫均按当前用户、映射名称、JiuwenSwarm 平台及各组模型筛选主 Trace。客户端离线或模型未就绪时仍可读取已保存映射。映射缺失时，对比实验详情仍返回 `200` 和已保存的配对、输出与分数，`pairing.mappingWarning` 给出原因。创建、复用和重扫仍需有效映射。

`traceAgentName` 是可选能力元数据，来源于 Manager 授权目录 `agent_name`，不从显示标签拆取。名称去除首尾空白后须为 1～128 个 Unicode 码点且不含控制字符，非法值视为缺失；按现有采集规范将 `default` 哨兵转为 `jiuwenswarm`。已有 Trace 的 `agentName` 和实验执行 ID 保留原值。

同一企业 ID 有多个有效名称时，优先采用在线客户端的名称。多台在线时按客户端记录 ID 升序取第一台，避免因心跳先后切换名称。没有在线客户端时，采用最近联系过且有映射的客户端。Trace 列表、追加、配对和监听自动使用该名称。映射缺失返回 `409` 与 `{ error, code: "JIUWEN_TRACE_AGENT_NAME_MISSING" }`，监听等待能力更新后重试。同一用户、框架、名称下的 Trace 共享候选范围；当前元数据不提供实例或群组隔离，也不冻结改名、目录删除或解绑后的历史映射。

## 创建普通单组实验

`POST /api/experiments` 使用 JSON。下面示例是已有输入/输出的普通实验，不触发 Agent 生成 Trace：

```json
{
  "name": "Example experiment",
  "type": "single",
  "evaluatorIds": ["preset-agent-task-completion"],
  "cases": [{
    "input": "Return the sum of 1 and 1",
    "actualOutput": "2",
    "referenceOutput": "2"
  }]
}
```

`name` 去除首尾空白后不能为空；`evaluatorIds` 至少一项。非监听模式至少一个 Case；监听模式需 `watchMode: true` 和非空 `agentName`。Case 可关联已有 `executionId` / `taskId`，还支持 `datasetInput`、参考答案和评估上下文。评估器是否需要参考答案取决于其注册元数据。普通分支成功返回 `200` 和 `{ id }`，此时创建的是草稿，尚未完成评估。

Benchmark 数据集分支使用其绑定、Case 选择和执行配置，成功可能返回 `201`；普通实验不允许直接选用 `benchmark:` 评估器。不要把普通示例套给 Benchmark 或 Skill 冻结快照实验。运行参数见[评估器运行与输出契约](./evaluator-output.md)，执行环境检查见[环境准备接口](./execution-environment.md)。

## SQLite 资产版本与逐轮 Case

普通实验可传 `assetVersions:{agent?:versionId,dataset?:versionId,evaluators?:{[evaluatorId]:versionId}}`。服务端按真实 Key 校验版本归属并冻结定义，不能用客户端自带的定义替换快照。评测集 Case 通过 `datasetId/datasetCaseId` 关联；逐轮定义保存在 `caseValues.turns`，执行端只接收 `{version:1,turns:[{id,input}]}`，不接收预期或评分规则。

多轮生成要求客户端明确上报 OpenCode v2 同会话续接能力。所有轮次和最终 Trace 完整后才开始评分；不支持的目标返回明确错误，不退化为首轮执行。旧请求无逐轮定义时保留单轮流程。

固定数据集版本的实验仅能追加该版本已有 Case；同输入多题须显式选择 Case，重复 Trace 不覆盖原答案、规则或结果。显式 `referenceOverride` 记录本次最终答案覆盖及原版本来源，不能改变冻结逐轮规则。版本接口及草稿 CAS 约束见 [资产版本契约](../platform/api-and-contracts.md#sqlite-评测资产版本与逐轮-case)。

Jiuwen 企业 Agent 手动追加和监听追加都会在写入前核对当前目录映射。映射缺失时，手动追加返回上述 `409` 错误码，监听保留该 Trace 供下一轮重试。映射有效时，Trace 仍须属于 JiuwenSwarm 并符合实验冻结的平台与数据集 Case。

## 启动与终态

`POST /api/experiments/:id/run` 启动已创建的实验。普通分支通常返回 `{ status: "running" }`；已经运行时返回 `alreadyRunning: true`。Benchmark 分支返回 `202`，可能带 `runId`；其他分支还可能包含执行生成或故障注入信息。HTTP 响应只是启动/受理结果，随后查询详情。

| 状态层次 | 读取方式与限制 |
| --- | --- |
| 实验状态 | 详情的 `status`；常见为 `draft/running/done/failed`，监听及取消流程另看相应字段 |
| 单行评估状态 | Case × evaluator 结果的 `status`，如 `pending/running/done/failed/cancelled`；`failed` 表示评估执行失败，和有效结果 `verdict: fail` 不同 |
| Trace 生成阶段 | Agent 退出后仍可能等待采集和入库；保留 Trace ID，查询错误阶段，不能只看 Agent 进程结束 |
| 取消状态 | 看取消记录和各目标退出确认；删除标记或指令回执成功不等于实际进程退出 |

网络中断后先查实验状态再决定是否重试。创建实验接口没有通用客户端幂等键承诺，不要在未知结果时反复创建。重评规则和运行超时由各评估配置控制，不能把模型连接测试超时当作评估超时。

## 重命名与停止监听

`PATCH /api/experiments/:id` 每次只修改一个字段：

- `{ "name": "New name" }`：名称去空白后为 `1`～`120` 个字符；成功 `{ success: true, name }`。不修改状态、冻结配置或历史结果。
- `{ "watchMode": false }`：停止继续监听新 Trace；成功 `{ success: true, watchMode: false }`。它不等同于终止已有执行。

两类修改不能合并到一个请求；`watchMode: true` 不属于该 PATCH 的支持操作。

## 停止与逻辑删除

| 接口 | 语义 |
| --- | --- |
| `DELETE /api/experiments/:id?stop=true` | 请求取消关联任务并逻辑删除实验；成功 `{ deleted: true, cancellation }`，已确认 `200`，待确认 `202` |
| `DELETE /api/experiments/:id` | 保留草稿回滚删除语义；已经启动的实验可返回 `409`，不要拿它替代停止操作 |
| `DELETE /api/experiments/:id/cases/:caseId` | 删除所属 Case，并返回 `experimentDeleted`；最后一个有效 Case 被删除时实验也逻辑删除。Skill 用例分析/A/B 另支持 `dataset:<源CaseId>` 选择器 |

取消记录会持久化待确认状态并重试，迟到结果不能复活逻辑删除条目。HTTP 请求被取消只代表客户端结束等待；确认退出仍以服务端取消状态为准。

## 错误

常见为 `400` 参数/身份缺失、`404` 目标不存在或归属不匹配、`409` 状态冲突、`503` 无法创建 Trace 生成任务、`500` 服务失败。环境准备、Benchmark 和 Trace 生成错误可能另带 `code`；按[对应协议](./benchmark-protocol.md)读取。保存响应以定位问题，不把所有分支都解析成 `{ id }`。

实现依据：[实验路由](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/route.ts)、[启动](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/%5Bid%5D/run/route.ts)、[详情与控制](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/%5Bid%5D/route.ts)。

[English](../../../en/reference/evaluation/experiments-api.md)

## 诊断运行与优化输入

单组实验创建时，数据集绑定中的 `contentHash` 由服务端读取数据集 Case 后计算，覆盖原始输入、预期输出、values（含评估器上下文目录）和 evaluationFocus，不信任客户端提交的指纹。匹配过程可规整空白，保存输入与参考答案时保留原文。诊断复测对带指纹的记录严格校验原文与指纹；旧记录只兼容原文或历史导入的 `trim().replace(/\s+/g, ' ')` 结果，不重写基线答案。诊断冻结后的输入、答案、执行与评分变化仍阻止复测，错误会指出具体字段。

新接口使用已登录用户的 API Key 校验实验、报告和 Skill 归属。前端提交 ID，服务端读取原始证据。

| 请求 | 行为 |
| --- | --- |
| GET /api/experiments/:id/cases/:caseId/diagnoses | 当前 Case 的故障诊断记录，包含运行 ID、状态和详情链接 |
| POST 同一路径 | resultIds + preview=true 预览输入。确认时提交 requestKey 和 expectedInputHash，返回 runId。新的 requestKey 创建新任务，不按输入内容复用历史；相同 requestKey 和输入的重试返回同一任务。force 参数兼容旧客户端，新任务不再需要该参数。输入变化返回 409，无有效被测轨迹返回 422 |
| GET /api/agent-debug/runs?runId=… | 当前运行的 status、error、ready 和候选核查进展 |
| GET /api/agent-debug/runs?runId=…&input=1 | 本次运行冻结的评测输入与 Skill 基线元数据 |
| GET /api/agent-debug/runs?runId=…&artifact=output | 已校验并发布的根因报告 |
| POST /api/agent-debug/runs | 使用 executionId 发起 Trace 诊断；可选 anchors 和 UUID v4 runId，返回 202 和运行记录 |
| GET /api/skills/by-name/:name/diagnosis-inputs?version=N | 核验有权限的 Skill 基线，返回文件和内容哈希 |
| POST /api/skills/by-name/:name/diagnosis-inputs | 提交 runId、findingIds、baseVersion、expectedContentHash、skillRelevanceConfirmed、constraints；baseVersion 必须等于执行时版本，expectedContentHash 必须匹配执行快照及对应历史版本。执行版本或快照哈希缺失返回 409，baselineVerified 不能绕过校验。返回工作台 sessionId |

同一用户的相同导入选择与约束可复用草案。Trace、报告和评测快照独立于原诊断缓存。单次快照上限 16 MiB；超限时返回错误，不截掉证据后继续执行。

前端使用返回的 runId 打开 `/agent-debug?runId=…`。实验 Case 与 Trace 诊断均通过 `/api/agent-debug/runs` 读取各自运行的输入、进度和报告。页面操作见[故障诊断指南](../../how-to/diagnosis/agent-debug/diagnosis.md)。

诊断使用内置 `agent-debug-diagnosis` Skill，最终报告 `output.json` 通过校验后才发布；发现按步骤的 `fm_list` 保存故障模式、发展过程、证据和修复建议。失败运行通过 `status=failed` 和 `error` 返回原因，不保存为成功空报告；合法空报告 `[]` 不等于证明执行正常。生成优化草案时，所选发现必须有可追溯的根因证据和 Skill 修复建议，外部工具故障不能直接进入 Skill 修改。
