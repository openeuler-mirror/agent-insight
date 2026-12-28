# REST 接口评审总表

按原有 358 项 API 清单、补核的页面调用和旧处理器维护对应关系。阶段 1 使用上一轮统计的 362 项新版目标作为核对基线。保留的操作都有新版入口，旧版已停用的操作有明确去向。业务行为在界面联调和真实实现阶段分别验收。

按新版入口查同一行即可看到旧操作、调用点与处理代码。搜索旧路径也能反查，同一旧操作出现在多行表示按业务分支拆分。旧接口按 `eabde5b0` 核对。[初版 OpenAPI](重构接口.openapi.json) 与 [SDK 设计稿](Agent-Insight平台SDK.d.ts) 保留评审时的接口设计，当前请求字段与响应以 [Server 模块契约](../../../apps/server/rest-interfaces/) 为准。

接口拆分、合并与跨模块调用的评审依据见[主方案 · 模块接口怎么设计](Agent-Insight前后端重构方案.md#3-模块接口怎么设计)。

Goal Plus 的专用观测、快照上报和安装变体已停用。通用 Trace、OTLP 和协作接口继续提供服务，已有快照派生的关系可通过协作图查看。

> **Skill 接口现状**　旧工作台和旧版优化对话已停用。`/skill-workbench` 页面跳转到 `/skill-opt`。生成会话仅由 [Skill 生成](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) 使用。正式版本的静态检查、触发评测集、实验和轨迹分析见 [Skill 评测](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json)，优化点生成候选和复测见 [优化](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json)，下载、确认和发布见 [候选管理](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json)。这些接口中保留的 `skill-workbench/skills` 路径仍在使用。页面迁移进度中的旧版操作和测试统计仅作历史记录。

## URL 规则

当前部署固定使用 `default`。表中 `{projectId}` 在调用时一律填 `default`，服务端拒绝其他值。前端和客户端自动带上该值。

页面按**业务归属**找入口。项目资源使用 `/v1/projects/{projectId}/{模块}/{资源}`；全局管理资源使用 `/v1/{模块}/{资源}`，按原调用方权限与资源归属授权。模块名为 observation、evaluation、diagnosis、optimization、platform、access。例：实验列表为 `GET /v1/projects/{projectId}/evaluation/experiments`，即使页面同时展示 Trace，列表仍归评测。URL 表达公开能力，数据库、Controller 名和所用运行时由实现选择。

登录与 OAuth 回调归 /v1/auth。采集器、设备和第三方也使用新版 URL。项目级操作带 projectId，平台按调用方凭据核验项目访问权。平台持久化命令后，经双向 WebSocket 推送到已认证的设备。外部系统主动使用平台的新版评测接口时，与页面使用同一个 evaluation 命名空间。旧地址和源码见总表第三列。

客户端的日常管理从本机 CLI 进入。停止采集、启停 RAS 和修改本机 RAS 配置直接调用设备上的客户端。表中的平台配置接口用于可选的集中管理，设备本地设置优先；任务下发、状态上报和结果回传仍使用设备通信接口。

## 核心业务入口

下表按使用者要完成的事情分组，例如上报 Trace、启动实验、发布 Skill，也列出了平台向设备下发任务的过程。列表筛选、登录鉴权、安装下载及外部协议仍在下方全量表中。九组是评审顺序，组内包含关联的查询或回执操作。

| 编号 | 工作流 | 可观察的结果 |
| --- | --- | --- |
| 1 | 采集器通过 OTLP 上报 Trace | 平台告诉采集器这批 Span 的接收情况。页面查询、实验选用某个版本是另外的操作 |
| 2 | 创建评测集 | 可选用的 Case 集合 |
| 3 | 启动实验 | 实验记录、进度与报告 |
| 4 | 提交评测作业 | 各 Case 的评分或失败原因 |
| 5 | 发起诊断 | 诊断报告 |
| 6 | 根据故障诊断优化 Skill | 候选版本、平台复测或自行验证记录、确认发布的版本 |
| 7 | 下发设备任务 | 设备先确认已保存命令，执行后再上报成功或失败 |
| 8 | 创建故障注入任务 | 任务编号和每个故障项的执行记录 |
| 9 | 将会话中已保存的 Skill 内容发布为新版本 | 已发布的 Skill 版本 |

**新版平台 REST 的共用字段**（OTLP 采集入口沿用自己的请求与响应格式）

| 字段 / 位置 | 必填 | 含义 |
| --- | --- | --- |
| projectId / 路径 | 路径含此参数时必填 | 所属项目；服务端核验资源归属和调用者权限。 |
| Authorization / 请求头 | 按入口鉴权 | 项目操作验证调用方；设备操作还须绑定设备身份。 |
| Idempotency-Key / 请求头 | 契约指定时必填 | 保存 Trace 指定版本、实验创建和启动、提交评测、发起诊断、候选创建和复测、命令入队。同一项目、调用身份和操作下，重试时用相同的键和参数可取回第一次的结果。复用该键却更改参数会返回 409。 |
| Asset | 指向已保存的数据时三项必填 | id 表示哪份数据，revision 表示哪个版本，digest 是用来核对内容的校验值。例如可用这三个值找到本次实验使用的评测集。 |
| Evidence | artifact 必填，traceId 可选 | artifact 指向本次评分或诊断要读取的运行数据。若数据来自 Trace，可用 traceId 找到原始记录。 |
| ApiError / 错误响应 | 采用该契约时 | code、error_id、request_id、message、retryable 均必返；页面展示错误码与定位编号。 |

展开各流程可看完整 URL、参数和时序。标注“字段待定稿”的三组列的是现有后端实际接收和返回的字段。新版字段和状态码仍待确认。

<details><summary>1 · 观测：采集器怎样上报 Trace？</summary>

**提交 Trace 批次并获取回执**

**POST** `/v1/projects/{projectId}/observation/traces`

客户端提交一批 Span，平台持久化原始批次和回执后返回 HTTP 202。客户端可用回执编号查询索引进度。[观测 REST 契约](../../../apps/server/rest-interfaces/observation/observation.openapi.json)

| 输入位置 | 字段或格式 | 必填 | 含义 |
| --- | --- | --- | --- |
| 路径 | projectId | 是 | 平台校验凭据对接收项目的访问权 |
| 请求体 | OTLP Trace 请求 | 是 | 直接发送 Span 数据。JSON 格式中按 resourceSpans → scopeSpans → spans 分组，也支持 Protobuf 编码 |
| 请求头 | Content-Type | 按编码填写 | JSON 使用 application/json，Protobuf 使用 application/x-protobuf |
| 请求头 | Authorization: Bearer 或项目会话 Cookie | 是，二选一 | 平台使用项目凭据或浏览器项目会话验证身份 |
| 请求头 | Content-Encoding | 否 | 可填 gzip，省略时按未压缩数据处理 |
| 请求头 | Idempotency-Key | 否 | 重试同一批次时可复用该键，省略时按原始内容摘要去重 |

| 输出 | 字段 | 含义 |
| --- | --- | --- |
| HTTP 202 | receiptId、state、sha256、errorId（可选） | 按回执编号查询批次状态。索引完成后可查询 Trace |
| 错误 | ApiError | 凭据无效返回 401，无权访问项目返回 403，复用同一幂等键提交不同内容返回 409，超出大小限制返回 413 |

```mermaid
sequenceDiagram
  participant C as OTel 采集器
  participant P as 平台 OTLP 接收接口
  C->>P: POST 一批 Span
  P->>P: 校验凭据、解码并持久化原始批次和回执
  P-->>C: HTTP 202 和批次回执
```

**标准 OTLP/HTTP exporter**

OpenTelemetry SDK 或 Collector 将 Trace 发到 `POST /v1/projects/{projectId}/observation/otlp/v1/traces`，通过 `Authorization: Bearer <项目采集凭据>` 鉴权。受理后返回 HTTP 200 和与请求编码一致的空 OTLP 响应，Trace 完成异步索引后可查询。[OTLP 接收契约](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json)

**用户查看或选用 Trace 时调用的接口**

**查看 Trace 列表：用户打开观测页面时调用**

**GET** `/v1/projects/{projectId}/observation/traces`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 查询参数 | cursor | 字符串 | 否 | 续页填上次响应的 nextCursor |
| 查询参数 | limit | 整数 | 否 | 每页条数，默认 50，最多 200 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | items | 是 | 每条含 Trace 编号 id、版本 revision、Span 数 spanCount |
| 200 | nextCursor | 否 | 读取下一页时传入 cursor |

**保存指定版本：实验或诊断需要重复读取同一份数据时调用**

**POST** `/v1/projects/{projectId}/observation/traces/{traceId}/snapshots`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | traceId | 字符串 | 是 | 要选用的 Trace 编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | revision | 字符串 | 是 | 从 Trace 查询结果中选定的版本 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 201 | artifact | 是 | 该版本数据的 id、revision、digest。例如选定 100 个 Span 的版本后，原 Trace 后续新增的 Span 不会进入本次评分 |
| 201 | traceId | 否 | 对应的原始 Trace 编号 |

</details>

<details><summary>2 · 评测集：创建可复用的 Case 集合（字段待定稿）</summary>

**POST** `/v1/projects/{projectId}/evaluation/datasets`

| 输入（默认请求体） | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| name | string | 是 | 数据集名称 |
| datasetKind / fields / cases | 类型标识 / 数组 / 数组 | 否 | 按评测集类型整理字段和测试用例；Benchmark 使用专门的导入流程 |
| description / targetAgent / targetSkill / tags | 描述、目标或标签 | 否 | 展示和筛选元数据 |

| 操作 / 成功状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 创建 200（旧行为） | success、dataset、warnings | 是 | 保存后的数据集及预处理提示 |
| Case 校验失败 422（旧行为） | details[].caseId、field | 按失败项 | 定位有问题的 Case 和字段 |

```mermaid
flowchart TD
  A["校验身份和名称"] --> B["校验字段唯一性、Case 类型和故障模式"]
  B --> C["规范化并保存数据集"]
  C --> D["返回数据集与提示，供实验选择"]
```

</details>

<details><summary>3 · 实验：创建 → 启动 → 查看报告</summary>

**创建实验**

**POST** `/v1/projects/{projectId}/evaluation/experiments`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | name | string | 是 | 实验名称 |
| 请求体 | plan | JobSpec | 是 | 评测集、评估器及执行模式，字段见流程 4 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 201 | id | 是 | 实验编号 |

**启动实验**

**POST** `/v1/projects/{projectId}/evaluation/experiments/{experimentId}/runs`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | experimentId | 字符串 | 是 | 实验编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 202 | id | 是 | 本次实验运行的编号 |

**查询实验报告**

**GET** `/v1/projects/{projectId}/evaluation/experiments/{experimentId}/report`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | experimentId | 字符串 | 是 | 实验编号 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | experimentId、job / results | 是 / 否 | experimentId 标识实验，job 包含任务进度。结果生成后可通过 results 读取 |

```mermaid
flowchart TD
  A["保存实验与固定计划"] --> B["按实验 ID 启动"]
  B --> C["检查实验能否启动，再调用评测调度接口登记任务"]
  C --> D["按 Case 评分，汇总报告"]
```

</details>

<details><summary>4 · 评测作业：直接评分或执行后评分</summary>

**提交评测作业**

**POST** `/v1/projects/{projectId}/evaluation/jobs`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | mode | string | 是 | score_only 或 execute_then_score |
| 请求体 | dataset | Asset | 是 | 本次评测使用的评测集编号、版本和内容校验值 |
| 请求体 | evaluators[] | EvaluatorRef[] | 是，至少一项 | 每项 key、version 必填；如需额外配置，可用 config 指向已保存的配置 |
| 请求体 | evidence[] | CaseEvidence[] | 仅 score_only，至少一项 | 每项必填 caseId 和 evidence；Case 必须对应数据集 |
| 请求体 | executionTarget | string | 仅 execute_then_score | 可用的执行端 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 202 | id | 是 | 平台已保存任务，可用此编号查询执行进度 |

**查询进度**

**GET** `/v1/projects/{projectId}/evaluation/jobs/{jobId}`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | jobId | 字符串 | 是 | 评测作业编号 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | id、state、completedCases、totalCases | 是 | 任务状态和完成量 |

**读取评分结果**

**GET** `/v1/projects/{projectId}/evaluation/jobs/{jobId}/results`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | jobId | 字符串 | 是 | 评测作业编号 |
| 查询参数 | cursor | 字符串 | 否 | 续页填上次响应的 nextCursor |
| 查询参数 | limit | 整数 | 否 | 每页条数，默认 50，最多 200 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | items / nextCursor | 是 / 否 | 每条结果对应一个 Case 和一个评估器。成功时返回得分及分值范围，失败时返回错误详情 |

**请求取消作业**

**PUT** `/v1/projects/{projectId}/evaluation/jobs/{jobId}/cancellation`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | jobId | 字符串 | 是 | 评测作业编号 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | state | 是 | cancel_requested、cancelled 或 already_terminal |

```mermaid
flowchart TD
  A["校验权限，固定 Case 和评估器版本"] --> J["登记作业，返回 202 和作业 ID"]
  J --> Q{"执行模式"}
  Q -->|"score_only"| E["读取这个 Case 对应版本的运行数据"]
  Q -->|"execute_then_score"| T["设备执行 Agent 后，上报本次运行的数据"]
  T --> E
  E --> S["逐 Case 评分，记录得分或失败"]
  S --> R["返回进度与分页结果"]
```

</details>

<details><summary>5 · 诊断：分析指定的运行数据，生成诊断报告</summary>

**发起诊断**

**POST** `/v1/projects/{projectId}/diagnosis/runs`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | executionId | 字符串 | 与 evidence 至少提供一项 | 直接从原始轨迹发起时，指定可访问的执行编号 |
| 请求体 | evidence | Evidence[] | 与 executionId 至少提供一项 | 用证据发起时至少提供一条，每项用 artifact 指定运行数据及其版本，可附原始 traceId |
| 请求体 | analyzer | AnalyzerRef | 否 | 指定时 key、version 均必填；省略使用配置的默认版本 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 202 | id | 是 | 诊断编号 |

**查询诊断进度与报告**

**GET** `/v1/projects/{projectId}/diagnosis/runs/{diagnosisId}`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | diagnosisId | 字符串 | 是 | 诊断任务编号 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | id、state | 是 | queued、running、completed 或 failed |
| 200 | report、analyzer | 否 | report 指向已保存的报告，analyzer 标明实际使用的分析器及版本 |

```mermaid
flowchart TD
  A["轨迹详情：选择一次执行"] --> C["故障诊断校验归属，固定证据和分析器版本"]
  B["实验用例详情：选评分项并预览证据"] --> C
  C --> D["执行诊断，保存报告或失败状态"]
  D --> E{"报告有证据指向具体 Skill 版本？"}
  E -->|是| F["根因报告按版本展示优化建议"]
  E -->|否| G["不生成 Skill 优化点"]
  F --> H["前往 Skill 优化，带入对应版本和优化点"]
```

两种入口都可在故障诊断中查阅报告。原始轨迹使用[诊断任务接口](../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json)，单个实验用例使用[用例诊断接口](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json)。后者由服务端读取原实验评分和执行证据。

</details>

<details><summary>6 · Skill 优化：确认优化点 → 配置优化策略 → 确认优化结果 → 发布</summary>

**通过故障诊断定位 Skill 问题**

从单个实验用例或一条原始轨迹发起故障诊断。只有报告中有证据指向所选 Skill 版本的发现才能成为该版本的优化点。下表路径以 `/v1/projects/{projectId}` 开头。

| 操作 | 接口与数据 |
| --- | --- |
| 诊断实验用例 | `GET /diagnosis/experiments/{experimentId}/cases/{caseId}/diagnoses` 查询可选评分和历史记录。同一路径用 `POST` 预览证据并提交该用例的诊断。 |
| 诊断原始轨迹 | `POST /diagnosis/runs` 指定执行记录，无需实验编号。 |
| 查询优化点 | `GET /optimization/skill-workbench/skills/{name}/optimizations?version={n}&diagnosisPoints=true` 按权限和版本返回已完成诊断中的优化点。 |

**创建优化候选**

**POST** `/v1/projects/{projectId}/optimization/candidates`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | diagnosisId | string | 二选一 | 单报告接口使用已完成诊断的编号，可用 selection.findings 指定报告中的发现序号 |
| 请求体 | sourcePoints | 数组 | 二选一 | 优化页面提交 1 至 30 条不重复的故障诊断发现，每条包含 diagnosisId 和从 0 开始的 findingIndex |
| 请求体 | skill | Asset | 是 | 从哪个 Skill 版本开始修改 |
| 请求体 | constraints | string | 否 | 与 sourcePoints 配套使用，补充优化要求，最多 8000 个字符 |
| 请求体 | verificationMode | string | 否 | 与 sourcePoints 配套使用。可选 platform 或 manual。未指定时，有可复测来源的候选默认用 platform，否则用 manual。 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 201 | id | 是 | 已保存的候选编号 |

**为每个来源配置复测**

用户确认优化点后，第二步按实验编号合并来源。同一实验只列一次，每轮都跑该实验的全部用例，便于同时看到改善和退化。不同来源单独计分。用户配置完策略并点击「开始优化」后，页面先创建候选，再按所选方式提交复测或提供下载。

| 来源 | 用户配置 | 平台处理 |
| --- | --- | --- |
| 数据集实验 | 核对原有执行配置 | 保留评测集版本、用例、评估器和执行设置，替换为本轮候选 Skill。 |
| 轨迹实验 | 每个实验分别选择智能体、支持下发 Skill 的在线实例和超时，模型可使用设备默认值 | 读取实验保存的输入、标准答案及来源轨迹，按任务和来源创建评测集。保留原评分规则，下发候选 Skill，使用新回答和新轨迹评分。 |

向 `POST /v1/projects/{projectId}/optimization/candidates/{candidateId}/retests` 提交 `plan.mode = source_experiments`。在 `sources` 列出全部来源编号，`traceTargets` 只包含轨迹实验，每个来源一项，包含 `sourceExperimentId`、`agent`、`executionTarget`、可选的 `model` 和 `agentTimeoutSeconds`。超时为 30 至 300 秒，同时受实例上限约束。提交时检查来源和执行权限，实际下发前再次核对。

自动转集要求轨迹有可复用的单轮输入、不同的执行记录和完整的评估器得分。未标注标准答案时仍保留空值。历史回答只用于诊断和原始得分对照。重试和后续轮次复用同一评测集版本，结果中可按来源轨迹逐条对比。没有可用实例时可以连接后刷新，或只生成一版下载验证。

**自行验证与发布**

以 `/v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations` 为根路径。

- 使用 `GET ?version={n}&downloadCandidate={recordId}` 下载完整候选 ZIP。下发中断时保留该轮候选，可重试或下载自行验证。已获得未通过评分的结果不能按下发中断处理。
- 用户实际验证后用 `POST /{recordId}/confirm-manual` 提交 `{confirmed:true}`，返回 `{record}`，状态为 `manual_verified`。确认不会生成复测得分。发布仍需单独确认，默认不激活。
- 迁移 073 在 `optimization_skill_versions` 增加 `optimization_verification`。发布记录区分用户自行验证和平台复测，历史版本允许为空，原有外部验证状态单独保留。

**提交复测**

**POST** `/v1/projects/{projectId}/optimization/candidates/{candidateId}/retests`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | candidateId | 字符串 | 是 | 候选编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | plan | 对象 | 是 | 优化页面使用 ExperimentRetest，设置 mode 为 source_experiments。原有单报告接口保留 Retest 的 JobSpec 形式 |
| 请求体 | files | 文件名到文本的映射 | 否 | ExperimentRetest 可携带确认修改后的候选文件 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 202 | id | 是 | 本次复测任务的编号。用户根据复测结果决定是否发布 |

现行[优化契约](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json)中的 `ExperimentRetest.plan` 使用以下字段。评分和保护规则见[实验对比与 Skill 验证](../../evaluation/dataset-parity.md#实验对比与-skill-验证)。

| 字段 | 取值与含义 |
| --- | --- |
| `mode`、`sources` | 固定为 `source_experiments`，列出全部可复测的来源实验编号，去重后 1 至 30 个 |
| `traceTargets` | 有轨迹实验时为每个来源提供执行配置，数据集实验不填 |
| `maxRounds` | 1 至 10 轮，默认 1 轮 |
| `scoreThreshold` | 可选，百分制最低分 0 至 100。新复测由服务端默认填入 80，显式传入 0 仍生效。仅已受理且未保存阈值的历史任务重试时沿用满分规则 |
| `protect` | 是否保护原有用例，页面默认开启 |
| `early`、`goal` | 多轮时可按目标通过率提前停止。目标为 1 至 100 的整数，按全部来源的用例总数计算 |
| `patience` | 0 至 10，连续无改善后停止的轮数。默认 0 表示关闭 |

```mermaid
flowchart TD
  A["确认优化点，核对 Skill 和版本"] --> B["配置优化策略，逐个核对来源实验"]
  B --> C{"验证方式"}
  C -->|平台复测| D["沿用数据集实验配置，补齐轨迹实验执行配置"]
  D --> E["生成候选，按来源重跑并评分"]
  E -->|继续迭代| E
  E -->|达到停止条件| F["确认优化结果，查看差异和逐条对比"]
  F -->|有可发布的推荐轮次| J["用户确认发布新版本"]
  F -->|无可推荐轮次| K["保留结果，不能发布"]
  C -->|自行验证| G["生成一版候选"]
  G --> H["下载候选并自行验证"]
  E -->|下发中断，可重试或下载| H
  H -->|确认验证通过| J
```

下载、确认自行验证与发布使用[候选管理接口](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json)。已经完成评分但效果未通过的候选，不能绕过复测结论改为自行确认。

</details>

<details><summary>7 · 设备：登记任务 → 推送 → 确认 → 回传</summary>

**平台登记待发命令**

**POST** `/v1/projects/{projectId}/clients/{clientId}/commands`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | clientId | 字符串 | 是 | 目标设备编号 |
| 请求头 | Idempotency-Key | 字符串 | 是 | 重试同一次操作时沿用此键 |
| 请求体 | messageId、type、version、correlationId、payload | 各类设备消息共用的字段 | 是 | messageId 标识这条消息，type 和 version 用来选择处理函数，correlationId 把结果与原命令关联，payload 指向具体内容 |
| 请求体 | attempt / sequence | 非负整数 | 否 | 重试序号及消息顺序 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 202 | id | 是 | 已登记命令的编号 |

**设备建立双向 WebSocket**

**GET** `/v1/projects/{projectId}/clients/{clientId}/commands`

设备携带注册凭据发起 WebSocket 升级，服务端校验项目和设备归属，握手成功返回 101。普通 GET 不再领取任务。完整消息见[设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json)。

| 消息 | 用途 |
| --- | --- |
| `REQUEST` | 通过 `device.heartbeat` 和 `device.capabilities` 上报在线状态、能力版本及清单 |
| `READY` / `COMMAND` | 设备声明可接收任务，平台推送完整命令 |
| `ACK` | 设备持久保存命令后确认消息编号、投递次数和摘要 |
| `PROGRESS` / `RESULT` | 按命令协议回传进度或结果，平台校验消息编号和投递次数 |
| `CANCEL` | 平台通知设备停止对应的执行 |
| `RECEIPT` | 平台返回相同 `requestId`、状态或错误，重复回执幂等处理，拒绝已过期的投递 |

普通实验、故障试验和 Benchmark 共用连接。独立 RAS 同步保留 HTTP 心跳、配置快照和加载回执。首次注册、OTLP 上报和产物上传继续通过 HTTP 完成。

**查询消息处理状态**

**GET** `/v1/projects/{projectId}/clients/{clientId}/messages/{messageId}`

| 输入位置 | 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- | --- |
| 路径 | projectId | 字符串 | 是 | 所属项目编号 |
| 路径 | clientId | 字符串 | 是 | 目标设备编号 |
| 路径 | messageId | 字符串 | 是 | 设备消息编号 |

| HTTP 状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 200 | messageId、state / error | 是 / 否 | queued、received、processed、failed；可附错误 |

```mermaid
flowchart TD
  A["平台登记命令"] --> B["WebSocket 推送，设备持久保存"]
  B --> C["设备通知平台已保存命令（ACK）"]
  C --> D["按 type 和 version 调用 handler"]
  D --> E["上报进度、成功或失败；关联原命令"]
```

</details>

<details><summary>8 · 可靠性：创建故障注入任务（字段待定稿）</summary>

**POST** `/v1/platform/fault-injection/tasks`

| 输入（默认请求体） | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| platform、agent | string | 是 | 执行平台和目标 Agent |
| items[] | 数组 | 是，至少一项 | 每项 fault 必填，submode 可选 |
| name / prompt / model | string | 否 | 任务名称、输入和模型 |
| workspace / timeout_seconds | 工作区配置 / 数值 | 否 | 指定工作区和超时，旧实现默认 180 秒 |

| 操作 / 成功状态 | 输出字段 | 必返 | 含义 |
| --- | --- | --- | --- |
| 创建 200（旧行为） | task、async、needsWorker | 是 | task 是已创建的任务，async 表示稍后执行，needsWorker 表示是否需要后台执行进程 |

```mermaid
flowchart TD
  A["校验任务与故障项"] --> B{"有在线且就绪的执行平台？"}
  B -->|"是"| C["创建任务及各次运行，初始 queued"]
  C --> D["返回任务，Worker 后续执行"]
  B -->|"否"| E["返回未就绪原因"]
```

</details>

<details><summary>9 · Skill 优化：验证通过后发布候选</summary>

**POST** `/v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/publish`

| 字段 | 用途 |
| --- | --- |
| `name`、`recordId` | 指定 Skill 和要发布的候选 |
| `confirmed: true` | 用户确认发布 |
| `verificationMode: "external"`、`activate: false` | 保存待外部验证的新版本，原启用版本保持不变 |

平台复测通过或用户完成自行验证并确认后，才能发布。成功返回 HTTP 200 和 `{version}`。候选详情和操作见[候选管理契约](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json)。

</details>

**仍待补齐。** 接口草案还需说明三件事：复制实验时沿用哪一版配置，启动时允许更改哪些参数，以及怎样查询单个优化候选的详情。三个已有入口的 JSON 示例保留在[目标 OpenAPI](重构接口.openapi.json)。

### 实验报告与评分明细

实验详情调用 `GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}/report?includeBaseline=true`。服务从当前项目和用户的历史中返回最多 50 个已完成的可比实验。普通实验对照评测模式、评测集版本、用例、参考答案配置、上下文来源和评估器版本，综合分计入人工修正。Benchmark 对照数据集摘要、适配器、官方评估器和用例集，显示官方评分均值。

用例详情从评分结果的证据中展示评分点、扣分、依据和建议。字段可用性随评估器版本而定。评测任务结果使用同一展示方式读取评分时保存的可选证据。

### 数据集编辑与发布

数据集详情页沿用草稿、撤销单条修改、放弃草稿和发布新版本的编辑流程。读取数据集仍返回已发布版本。草稿按项目、工作区、所有者和数据集隔离，服务实例共用事务存储。

| 新版接口 | 页面用途 |
| --- | --- |
| `GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft` | 加载当前用户的草稿，响应包含 `draft`（可为 `null`）。 |
| `PUT /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft` | 保存完整的草稿定义。请求体为 `baseRevision` 和 `content`，使用 `If-Match` 提交当前草稿版本，首次提交传 `"0"`；`Idempotency-Key` 标识本次改动。新增、修改、删除或撤销某条数据项都通过此入口保存。 |
| `DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft` | 按 `If-Match` 放弃当前草稿。 |
| `POST /v1/projects/{projectId}/evaluation/datasets/{datasetId}/draft/publish` | 按 `If-Match` 发布草稿。使用 `Idempotency-Key` 重试时返回同一版本。 |
| `PATCH /v1/projects/{projectId}/evaluation/datasets/{datasetId}?view=metadata` | 修改由 Trace 生成的已发布数据集的名称和描述。沿用 `If-Match` 和 `Idempotency-Key`，服务读取该版本并保留用例、字段与生成任务记录。 |

草稿使用现有 `platform_setting_documents` 的独立数据集键保存。发布事务锁定草稿并核对已发布版本后，同步写入新版本、回执，清除草稿。版本冲突通过错误码提示刷新或放弃过期草稿。

### 平台模型配置与观测接入

模型注册、编辑、默认模型和联网搜索使用项目级 `GET /v1/projects/{projectId}/platform/model-config` 与 `POST /v1/projects/{projectId}/platform/model-config`。连通性测试使用 `POST /v1/projects/{projectId}/platform/model-config/test`。用 `view=registry` 读取注册面板摘要。自定义模型可在连接测试和保存请求中提供可选的 `config.maxTokens`（1 至 32768 的整数），模型摘要回显该值，省略后保存即清除。上限变更会更新模型配置版本。服务端忽略旧客户端提交和历史配置中的 `maxOutputTokens`，再次保存该模型时移除旧字段。模型和调用方都指定上限时取较小值，只有一方指定时使用该值。OpenAI 兼容请求（含流式请求）未指定上限时省略 `max_tokens` 和 `max_completion_tokens`，由服务商决定上限。Anthropic Messages 未指定时补 16384 Token。生成遇到输出截断时，使用原始输入和同一模型配置版本，在原任务期限内精简重试一次。未完成的响应不得保存为草稿。Skill 静态评估及候选复测使用绑定的模型版本。页面和调用方随接口一起切换，旧评测命名空间中的设置入口停用。

对外的通用模型代理和任务模型代理均已下线。评测、诊断、优化等业务通过 Core 内部模型配置服务调用模型。客户端本地网关、OTLP 上报和 Skill 同步保持独立。历史迁移保留原表及校验和，服务不再读写任务代理会话与调用记录。

## 页面迁移进度

以归档中的 57 个旧页面路由为基线。`/skill-eval/_batch` 是 Next.js 私有目录，批量评测行为计入专项评测。推理基础设施、Token 与任务分析及 Agent 运行时管理已下线，保留 59 个页面路由。下表列出保留的新版能力。REST 服务接入状态见下方核对表。

清理后在 Chrome 中用中英文打开全部保留页面。浏览器实测 Trace 导入导出、PDF 解析、批评测、设备实验、工作台 A/B 与静态评测、版本预览、独立账号登录和密码变更。隔离 PostgreSQL + ClickHouse 的 16 个系统测试套件共 50 项通过，含退役接口 404、OTLP 指标归档和跨实例读写。

| 范围 | 旧页面 | 新版操作入口 | 联调核对项 |
| --- | --- | --- | --- |
| 界面语言 | 登录页及全站导航 | 中英文切换和刷新后恢复，文案维护在独立 JSON 词典 | 核对登录、跨页导航和业务表单中的切换行为 |
| 入口 | `/`、`/login`、`/quickstart` | 新版首页、项目 Token、账号密码、组织登录、IDaaS 和首次设置密码。引导支持继续、完成、跳过、暂缓、停用与重置 | 项目选择以及旧组织单点登录的部署参数核对 |
| Trace | `/trace` | 导入导出、服务端简单与高级筛选、时间范围、排序及游标分页。详情支持新增、替换或移除标签，查看执行会话与可靠性时间线，也可发起 Trace 诊断 | Trace 大纲、图形化交互和记录编辑权限；编辑、删除及 RAS 事件契约已登记 |
| Agent 与仪表盘 | `/agents`、`/dashboard` | Agent 列表、筛选、分页、删除、Trace 与版本下钻。仪表盘含趋势、可靠性、性能、模型、工具、Agent、编排页签和单 Agent 详情 | 集中 RAS 配置与设备配置的作用范围、仪表盘图形交互 |
| 协作 | `/observe/collaborations`、`/observe/collaborations/[collaborationId]` | 协作图、证据与重关联 | 协作独立交互原文视图 |
| 使用分析 | `/usage` | 启用后提供管理员使用分析与使用事件写入 | 事件计数与 Trace 关联准确性 |
| 旧预告和跳转 | `/memory`、`/skill-release`、`/optapi` | 保留原有首页跳转或预告页状态 | — |
| 实验 | `/experiments`、`/experiments/new`、`/experiments/[id]`、`/experiments/[id]/cases/[caseId]` | 现有创建、启动、停止和报告。实验详情可复制运行、改名、删除、追加用例、重新扫描。用例详情可重跑、查看输出、人工评分与清除、评论、发起和查看诊断 | 添加 Benchmark 环境准备、使用已登记的执行目标、从详情启动，读运行报告和产物。核对参数、子用例详情与诊断交互 |
| 评测集与评估器 | `/dataset`、`/dataset/[id]`、`/metrics`、`/metrics/evaluators/[id]` | 手工评测集、Trace 评测集生成与进度恢复、取消清理和删除。评估器列表、版本、创建、编辑、发布、删除、Skill 关联及导入 | Benchmark 评测集浏览与发起、Trace 选样回流、可靠性用例配置及 JSONL 导入 |
| 专项评测 | `/evaluation/[id]`、`/skill-eval`、`/skill-eval/grayscale`、`/skill-eval/trigger/[skillName]` | 静态评测，触发评测集编辑、导入、AI 草稿和运行取消。A/B 与批量任务能创建、启动、评测、终止、重试和读结果。质量分析可下钻执行 | 独立轨迹与实验轨迹的配对、追加、终止、自动观测和流程匹配；多评测集编排与质量诊断联动 |
| 质量监控 | `/quality` | 按 Agent、时间范围与 Skill 查看总分、维度、问题与趋势。选择时段查看执行明细及关联 Trace | [沿用已定义的三个项目级质量监控读取操作](../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json) |
| 版本管理 | `/version-management`、`/version-analysis` | 版本与业务标签增删改、按 Trace 标签比较版本、查看结果与导出分析 JSON | 标签前缀分组、实验资产版本视图 |
| 诊断 | `/fault`、`/diagnosis-runs/new`、`/diagnosis-runs/[runId]`、`/diagnosis-runs/debug` | `/diagnosis` 发起诊断、查历史，`/diagnosis/runs/[runId]` 查看报告，`/diagnosis/debug` 调试 | 从用例或轨迹发起，核对证据和报告，按 Skill 版本进入优化 |
| Skill 优化 | `/skill-opt`、`/skill-opt/[name]/[version]` | 选择 Skill 及正式版本，确认诊断提出的优化点，配置策略，查看候选差异、复测结果和发布状态 | 逐个来源核对执行配置，轨迹自动转集并重跑。下发中断可重试或改为自行验证 |
| Skill 管理与生成 | `/config/skills`、`/skill-detail`、`/skill-history`、`/skill-generator` | 管理文件、版本和启用状态，查看历史，使用独立生成会话处理附件、编辑和发布 | `/skills?openSkillId=…` 打开目录。`/skills` 与 `/skill-workbench` 跳转到 Skill 优化 |
| 客户端管理 | `/accessconfig/client` | 设备状态、筛选分页和 RAS 配置读取、保存、恢复默认、同步及投递状态 | 注册、心跳、能力声明、配置回执和控制状态已列入契约，待客户端联调 |
| 接入配置 | `/accessconfig`、`/accessconfig/channels`、`/accessconfig/health`、`/accessconfig/install`、`/accessconfig/webhooks` | 安装器和资产、一次性令牌、按框架配置和 OTLP、LlamaIndex、Dify、Langfuse 接入说明。渠道、健康和 Webhook 保留旧预告状态 | 核对安装脚本、外部采集和设备协议的真实交付 |
| 模型配置 | `/modelconfig`、`/modelconfig/registry`、`/modelconfig/web-search` | 模型配置增删改、连通性测试、默认切换、单价编辑、联网搜索启停 | 核对实验向导的运行时模板、权限和环境准备 |
| 项目与账号 | `/config/accounts`、`/config/password` | 账号列表、新建、批量导入、停用、重置、首次设置与修改密码 | 核对成员查询、权限校验和登录身份来源 |

以下分步迁移记录及数量反映当时的验收范围。现行对外接口以 OpenAPI 为准，已下线的接口在新旧接口覆盖总表中标明。

### 第 1 步覆盖核对

上一轮的 362 项目标逐项核对，包括当时还待确认的 145 项。独立操作按 HTTP 方法和路径匹配，路径参数名不影响计数。一条旧操作复用其他契约时，沿着表中目标 URL 和查询参数查找入口。

| 范围 | 基线目标 | 保留独立入口 | 调整路径或合并 | 旧版已停用 | 待确认 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 页面/平台 | 301 | 287 | 13 | 1 | 0 |
| 设备/外部 | 61 | 58 | 2 | 1 | 0 |
| 合计 | 362 | 345 | 15 | 2 | 0 |

15 项包括 14 项合并及 1 项改名。合并后的目标、另行补登记的入口以及基线已有接口合计为 348 个独立 OpenAPI 操作。故障注入独立判分和固定返回 410 的旧模型代理已在旧版停用，另有一个固定返回 501 的批量删除从原清单中排除，按 ID 删除照常保留。

| 优先功能 | 新版页面操作 |
| --- | --- |
| Benchmark | 在评测集浏览、选定版本并进入实验创建。准备环境并查看进度，从实验详情启动，读取报告和下载产物。Skill 版本页可请求生成 Benchmark。 |
| 轨迹评测 | 从 Skill 评测进入轨迹工作区。选择独立或实验批次，绑定评测集版本与 Trace，支持追加、查看、取消及自动匹配。 |
| Skill 评测 | 读取正式版本的静态评测，创建实验、建立触发评测集、查看报告，按诊断结果提出优化点。 |
| Agent 调试 | 在 Trace 详情和诊断工作区检查调试报告与 Skills 分析，查看步骤和证据，必要时重跑或将报告用于诊断。从调试工作区也可进入通用 Agent 执行与人工答复。 |

第 1 步验证了 57 个旧路由对应关系、66 个生产页面地址及 9 条带参数的深链接。共核验 55 份 OpenAPI 的方法和路径、操作标识、路径参数和引用。HTTP 页面冒烟检查覆盖页面可加载及预期跳转。后续联调核对 Benchmark HTML 下载与旧预览的差异、Benchmark 子用例诊断、工作台逐用例参考输出和内嵌统计等页面细节。轨迹失败项通过新批次重评，原批次内重评的交互待核对。

接口文件按模块放在 [服务端 OpenAPI 目录](../../../apps/server/rest-interfaces)。`x-implementation-status: contract-only` 标记现阶段只定义了契约的接口。

### 第 2 步接口与 Mock 核对

| 模块 | 已有实现 | 已接可选 Mock | 仅有契约 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| 观测 | 8 | 69 | 0 | 77 |
| 评测 | 12 | 86 | 0 | 98 |
| 诊断 | 0 | 31 | 0 | 31 |
| 优化 | 0 | 64 | 0 | 64 |
| 身份与访问（`access`、`auth`） | 2 | 18 | 0 | 20 |
| 平台（`platform`、`clients`） | 5 | 53 | 0 | 58 |
| **合计** | **27** | **321** | **0** | **348** |

上表按 REST 的 HTTP 方法与路径去重。旧入口合并到同一新版操作时只计一次，共享入口已有真实服务时归入「已有实现」。可选 Mock 通过启动开关启用。部分入口只支持示例资源或特定操作，具体条件见契约中的 `x-mock-scope`。所有登记的 REST 操作均已有真实实现或可选 Mock。启用 Mock 后能验证其所声明范围内的请求与响应。

#### 按业务流程核对 Core

一条页面流程可以调用多个 REST 入口。同一个 Core 方法也可以服务多个入口。每条流程以 Controller 实际调用和启动装配为准，记录哪些步骤可以联调，哪些步骤还缺实现或入口。

| 页面操作 | REST 操作与 Core 方法 | 已接入范围 | 联调条件和真实实现待办 |
| --- | --- | --- | --- |
| Trace 导入、浏览及标签管理 | 导入、列表、详情、导出 → `ObservationService.importTrace/listTraces/getTraceDetail/exportTrace`。标签目录及绑定 → `TraceTagService.listTags/createTag/updateTag/deleteTag/listExecutionTags/addExecutionTags/replaceExecutionTags/removeExecutionTag`。详情页用 `findExecutionForTrace` 找到关联执行。 | Trace 用 PostgreSQL 和 ClickHouse。标签目录与绑定用 Mock，绑定前读取真实 Trace。 | 高级筛选和按标签搜索已接合成数据及已索引 Trace。标签持久化待真实实现。 |
| 普通实验向导与评分状态 | Agent 概览通过 `traceCount` 返回查询范围内的 Trace 数。普通实验的 `plan.evaluatorDefaults` 保存 LLM 统一超时与重试，`evaluatorSettings` 保存逐项覆盖和文本匹配参数。 | 初次执行、重评和追加用例使用同一组冻结配置。缺触发分析标注时，未计分结果附带 `failureCode`，评估器进度为 `failed`，其他结果照常保存。 | 兼容只有逐项设置的历史实验。 |
| 普通实验创建、启动和查看评分 | 评测集 → `DatasetService.list/get/create/replace`。实验 → `ExperimentService.create/start/report/cancel`。 | 支持真实数据集、已归档 Trace 和评估器。执行后评分由实际运行时或设备配置启用。 | 追加、重扫及按结果重评在工作台联调。普通实验的用例与报告复用真实评测集和 Trace。 |
| 实验人工评分与评论 | 评分与评论 → `ExperimentFeedbackService.updateHumanScore/listComments/createComment/deleteComment`。用例管理查询调用 `withScoreAdjustments` 补充人工分。 | 工作台、实验式轨迹和普通实验均可联调。人工分与机器分同时保留。评论按实验、用例或结果读写。 | 普通实验反馈和评分汇总的真实实现。 |
| 轨迹与 Benchmark 评测 | 独立轨迹走 `TrajectoryEvaluationService`，实验式轨迹走 `TrajectoryExperimentService`。执行端及评估端的进度和上传分别共享 `BenchmarkCallbackService.progress/upload`。 | 可选 Mock 支持提交、查看评分与 Benchmark 设备回调。 | 独立轨迹和实验式轨迹支持终止本人批次。真实设备和评估端接管 Benchmark 属于真实依赖验收。 |
| Skill 静态评测和 Watch Mode | `WorkbenchEvaluationService` 读取正式版本静态检查结果、创建实验和跟踪轨迹。 | 指定 Skill 版本可走 Mock。 | 静态评测按正式版本读取，旧会话草稿不参与。 |
| 发起 Trace 诊断及 Agent 调试 | `ObservationService.freeze` 生成快照，`DiagnosisService.startRun/getRun` 返回诊断结果。`AgentDebugService` 提供独立调试报告。 | 真实 Trace 快照加 Mock 诊断。会话和调试限定示例执行。 | 覆盖用例诊断的预览、提交和报告，输入取已接入实验的证据。模型和常规执行的诊断仍需真实依赖。 |
| 项目登录与快速开始 | `AccessService.authenticate/getIdentity` 校验项目令牌。`GET/POST /v1/platform/guide` → `QuickstartGuideService.readProgress/updateProgress`。 | 项目令牌已可用，引导 Mock 支持恢复进度、完成、跳过、暂缓、停用和重置。 | 账户创建、改密、组织及 IDaaS 登录均支持本地测试账号联调。实际组织身份提供方和引导进度持久化属于真实实现。 |
| 设备领取和回传结果 | 命令领取、确认和结果回传 → `DeviceCommandDeliveryService.claimNext/acknowledge/complete`。 | 已配置设备的执行链路可接真实实现。`enqueue/getReceipt` 供内部实验使用。 | 真实设备开启时可提交命令和查询回执。安装下载、注册、心跳、RAS 配置快照和回执可用离线设备联调。 |

#### 第 2 步集中验证与范围

| 流程 | 核对结果 |
| --- | --- |
| 观测与采集 | Trace 导入、索引、详情和导出沿用真实存储。Langfuse 的独立测试凭据可上报 OTLP JSON 或 gzip JSON，重试复用同一批次。协作、日志、指标和框架补充接口支持离线联调。 |
| 评测和诊断 | 普通实验继续使用真实评测集、Trace 和内置评估器。评测集生成、请求管理、批量及专项评测用 Mock。实验用例诊断复用已选用例与评估结果。 |
| 优化与 Agent | Skill 目录、版本、归档、候选和会话使用同一项目 Mock。Skill 生成支持 SSE 问答和确认，评测页可查后台任务状态。测试运行时离线返回，已配置的 OpenCode 仍供真实实验使用。 |
| 身份和设备 | 组织、IDaaS 路由可使用站内测试账号完成授权和回调。注册令牌一次性消费。设备配置快照支持条件读取，报告过期配置版本返回冲突。 |
| 模型代理和下载 | 两种模型协议支持离线 JSON 与 SSE。任务代理可读回模拟用量。文档解析支持 UTF-8。客户端安装器支持 21 个系统组合，资产目录 62 个选项中 58 个有有效格式的样例。 |

集中验证通过服务端和 Core 类型检查、Web 类型检查和生产构建。仓库单测 235 项，Web 专项单测 14 项，系统测试 22 项。真实 OpenCode 使用本地模型响应服务完成评分、取消和独立设备执行。混合启动验证了 Trace 与实验在开关关闭后仍可读。

浏览器逐条验收从第 3 步继续。VSIX 两个包和两个清单需要交付产物，联调时返回 `INSTALL_ASSET_MOCK_UNAVAILABLE`。PDF 解析返回 `415`，Langfuse Mock 支持 JSON 编码，protobuf、真实安装、外部身份提供方及上游模型调用在第 4 步验证。

### 第 3 步浏览器验收记录

用旧版归档源码核对 57 个旧页面入口及主要操作。66 个新版入口在 Chrome 中分别用中英文打开，合计 132 次页面检查。动态路由加载检查允许用占位参数；业务操作使用真实导入数据或明确的联调样例。验收环境使用生产版 Web、独立 REST 进程、隔离的 PostgreSQL 和 ClickHouse。

| 模块 | 已通过的浏览器操作 | 后续真实依赖或验证边界 |
| --- | --- | --- |
| 观测 | 单文件及批量导入、逐文件结果、失败重试及暂停和恢复；现有 Trace 搜索、导出、标签与版本对比。真实 OTLP 增量上报后自动刷新，支持暂停、手动刷新、按类型及名称筛选、查看步骤输出。从 Trace 打开原生 Agent 协作图，可回到证据中的具体步骤。大盘趋势、六类下钻页签、箱线图、全局协作网络和基础设施九组历史图表完成交互验收。 | 原生调用只连已确认的证据，缺少关联的外部会话显示未解析。统一时间线已验收，各框架专属视图尚未逐一核对。真机采集、RAS 上报及图表在生产数据下的覆盖率续到真实依赖验证。 |
| 评测 | 普通评测集创建、编辑、删除和历史读回。可靠性评测集校验模式和参数，超限返回带定位编号的双语错误；纠正后可保存、编辑并读回旧版本。普通实验按保存的 Trace 与评测集版本评分为 100。Benchmark 跑完两条用例，可下载产物、预览用例评分和证据、提交诊断并查看报告。自定义评估器、独立和实验式轨迹评测、实验批次内重评、批量、质量下钻及 A/B 判分通过。 | 可靠性评测集本身走真实版本存储，新增或编辑需要故障模式目录，目前联调由 Mock 提供。Benchmark 设备执行和真实诊断引擎留到第 4 步。 |
| 诊断 | 从异常执行发起对话并刷新读回，无效编号有错误码。归档 Trace 诊断、Benchmark 子用例诊断和 Agent 调试报告均可从页面打开。 | 诊断报告由 Mock 生成，真实模型和常规执行留到真实依赖验证。 |
| 优化与工作台 | Skill 目录、版本、生成、优化计划与草稿采纳。生成会话可选模型、通用或运维场景、联网搜索，刷新后可读回；可答复模拟追问和权限请求。静态评测失败后可生成、复测和发布候选，登记外部验证失败时激活被拦截，改为通过后单独激活，Skill 库显示新版本。Watch Mode 可自动追加和停止。 | 真实模型、Tavily 搜索、外部验证执行和发布部署仍需接入对应服务。 |
| 项目身份与平台 | 项目令牌登录、账户创建及首登改密、组织和 IDaaS 测试账号登录。快速开始、模型和定价、设备 RAS 配置、安装下载、Skill 生成流式问答和用量下钻。 | 真实身份提供方和设备安装须另验。两个 VSIX 包及两个清单等待实际交付产物。 |

双语检查覆盖切换、刷新保留语言以及切换后保留草稿和错误编号。图表、诊断操作、生成设置、候选验证状态均在 Chrome 复验。样例内容及业务报告可携带原始语言。

第 3 步收尾时登记 350 个 REST 操作。其中 29 项已有实现、321 项可装配 Mock。新增入口是按 Trace 查看原生协作图，以及登记 Skill 版本的外部验证结果。可靠性评测集保存和 Benchmark 用例诊断沿用现有路径。两端类型检查与生产构建通过，仓库单测 247 项、Web 专项单测 14 项，以及 PostgreSQL + ClickHouse 系统测试 22 项全部通过。系统测试包括双实例版本读写、设备执行和 OpenCode 评分，模型响应由本地测试服务提供。

进入第 4 步前已核对基线。关闭全部 Mock 后可读取已归档 Trace，创建普通评测集、发起普通实验并得到 100 分，也可读回已保存的可靠性评测集版本。缺少真实故障目录时，创建可靠性评测集返回 `DATASET_FAULT_REGISTRY_UNAVAILABLE`，保留本次错误编号。上述读回使用本轮隔离库。

### 第 4 步真实实现迁移记录

按 OpenAPI 的方法和路径统计，共有 352 个 REST 操作。工作台与 Agent 调试迁移后，223 项已有真实实现，129 项仍为 Mock。当前批次的完成数和验证见下文。只接通部分业务分支的共享接口按契约注明适用范围。

| 模块 | 已接入的真实能力 | 仍待迁移或验证 |
| --- | --- | --- |
| 观测 | Trace 查询、导出、标签和看板。RAS 事件去重回查，OTLP 日志和指标归档，Langfuse JSON 或 gzip 接收。框架交互入库、OpenCode 会话结束、Claude 上下文补充，以及协作事件、会话绑定和证据跳转。任务文本、标签与用户反馈按调用者保存。Goal Plus 快照支持去重、版本回放保护和同一提交身份的 Trace 关联。已激活的上传 Skill 有真实下载清单。 | 推理采集源与历史查询、服务端 OpenCode 目录同步、采集模型代理。删除和最终结果重评需要处理相关数据及索引。 |
| 评测 | 普通和可靠性评测集版本、普通实验按原评测集版本和 Trace 复测、实验评论和人工评分、评估器目录版本、手工评测配置、Trace 草稿与回流。已有 Trace 的批量任务走真实评估器。Benchmark 支持登记设备执行、产物回传、评分及报告。独立和实验式轨迹评测支持保存证据、按版本配对、使用真实模型评分和跨实例状态查询。工作台内嵌用例评测使用注册评估器，可运行固定 Skill 快照。Watch Mode 自动评分已入库的匹配 Trace。 | Benchmark 样本自动生成、官方 Benchmark 运行环境、数据集批量执行、工作台触发分析和 A/B 专项评测、质量报告、自定义轨迹评估器、Skill 关键动作提取及语义匹配。 |
| 诊断 | 规则诊断检查已保存的 Trace，保存报告。普通实验用例可预览原评分并诊断所选 Trace。Agent 调试可以读 Span 和 RAS 证据。执行诊断对话读取已索引的证据和先前消息，模型回复入库后返回，换实例可续问或重放。 | 专用 RAG Chunk 分析和 Benchmark 用例诊断需对应适配。 |
| 优化 | Skill 上传、版本、ZIP、流程图、外部验证和激活。Skill 生成支持真实模型、会话、附件和发布。按调用者读取已索引 Trace 的版本统计。工作台支持静态问题修复和复测。独立 Skill 优化保存会话、计划和 AI 草稿，采纳后在同一事务激活新版本并清空草稿。 | 通用候选的评测问题归并、同配置 Agent 行为复测、工作台通用候选同步和企业 Skill 同步。 |
| 平台及设备 | 快速开始、模型配置、价格和用量。安装令牌、设备登记、能力回报和 RAS 配置投递及回执。独立部署可启用本地账号、密码会话、权限校验和项目成员读取。 | 组织账号与 IAM、任务模型代理、故障注入运行器、Agent 交互问答和授权，以及实际安装和 RAS 运行时重载验收。 |

上一批集中验证使用 PostgreSQL + ClickHouse。仓库单测 254 项、Web 单测 14 项、系统测试 28 项通过，两端类型检查和生产 Web 构建通过。关闭 Mock 的 Chrome 覆盖框架 Trace 与协作证据、批量评分、普通实验复测及用例诊断、Skill 会话、附件和用量历史、设备 RAS 配置。框架协作、批量评分、Skill 会话和用量历史及 RAS 配置均检查了中英文。OpenCode 系统测试使用实际进程和本地协议端点。openGauss、真实外部模型、真实企业身份和 Benchmark 实际执行设备需在目标环境验收。

#### Benchmark 和轨迹评测验收

本批递归执行仓库单测 264 项、Web 单测 14 项及 PostgreSQL + ClickHouse 系统测试 30 项，全部通过。两端类型检查和生产 Web 构建通过。Benchmark 浏览器复验使用同一份报告检查 100% 覆盖率、两个得分、产物原文和中英文切换。

| 链路 | 关闭 Mock 的本地验收 | 目标环境单独验收 |
| --- | --- | --- |
| Benchmark | 登记设备从一个实例领取任务，实际运行命令并上传文件。独立评分进程从另一个实例下载并校验内容，计算出 100 分和 0 分。双实例读回相同报告，重启后可读取评分和产物。浏览器核对实际得分、百分比、两份产物及中英文。 | 官方 Benchmark 数据及镜像、目标设备工具链、实际 Agent 和模型、兼容评分程序、持久目录及 HTTPS 调用和回调网络。验证实际设备执行和官方评分一致性。 |
| 独立和实验式轨迹评测 | 使用实际入库 Trace 和已发布评测集版本，向本机模型协议端点发真实请求。核对有分、零分、无效响应错误、配对报告、重试、自动观测及跨实例取消。 | 验证目标 PostgreSQL 和 ClickHouse 部署环境，使用项目正式模型或配置的 OpenCode 路径跑真实 Trace，复核评分质量和模型超时。 |

Benchmark 每台设备同时运行一个用例。取消会阻止迟到的结果更改平台状态。外部程序中止和容器清理由实际运行器及本地超时处理。

#### 工作台内嵌评测和 Agent 调试验收（首版历史记录）

本批 PostgreSQL + ClickHouse 系统测试 33 项、仓库单测 270 项和 Web 单测 14 项全部通过。两端类型检查和生产 Web 构建通过。

| 链路 | 关闭 Mock 的本地验收 | 目标环境单独验收 |
| --- | --- | --- |
| 静态评测、AI 修复与候选 | 固定原始 Skill、问题和候选文件，实际请求本地模型协议端点。候选可通过或失败，模型改动范围错误有定位编号。修复失败或取消后，新操作键可在原会话重新排队，相同键重放复用任务。复测通过的候选可以跨实例幂等发布为待外部验证版本。Chrome 验证刷新后重新打开修复、中英文切换和复测分数。 | 正式模型修复质量。真实 Agent 开启所需工具和外部依赖后验证候选行为。 |
| 内嵌用例评测与 Watch Mode | 旧 Trace 按固定评测集版本评分为 100。符合账号、版本和用例输入的新 Trace 评分为 0。原有分页有较多旧 Trace 时仍找到新 Trace。停止后新 Trace 不再入队。配置实际 OpenCode 程序和本地模型端点后，验证固定 Skill 快照的执行与评分。 | 真机 Agent、模型和收集端，核对 Trace 记录了 Skill 名称、版本、输入与输出，以及生产负载下的自动归入时延。 |
| Agent 调试与调试工作台 | 保存实际 Span 和 RAS 事件、证据报告及产物。验证跨实例取消、迟到结果拦截、报告导入、无模型规则路径和配置模型时的错误记录。实际 OpenCode 进程使用本机模型协议端点运行调试输入并读回历史。 | 使用正式模型和实际运行时，复核诊断质量、工作区可见证据及共享产物路径。 |

候选复测复用静态规则。按原执行配置重新运行候选 Skill、工作台触发分析和 A/B 评测仍待相应执行适配。

#### 原有 Mock 的接续迁移

在先前一批 129 项中，48 项接入真实实现，1 项已有真实的 Goal Plus 预检处理，经复验后更正标记。该批结束时 352 个 REST 操作中 272 项可走真实实现，余下 80 项由最终批次收尾。

集中回归通过 PostgreSQL + ClickHouse 系统测试 37 项、仓库单测 270 项和 Web 单测 14 项。两端类型检查及 Web 生产构建通过。接入链路使用隔离数据库和两个平台实例。模型请求通过真实协议发往本地测试服务。实际 OpenCode 进程参与普通实验用例重跑。本批未进行浏览器验收。

| 模块 | 关闭 Mock 可用的操作 | 验收重点 |
| --- | --- | --- |
| 观测 | Goal Plus 快照、来源、目标及运行查询和重新关联。Skill 清单按调用者列出实际激活版本及固定版本下载地址。 | 双实例验证快照重复和旧版本回放、源身份冲突、关联的 Trace 及协作关系回读、未授权请求及版本切换。Goal Plus 的预检已有通用处理，复验后更正其契约状态。 |
| 评测 | 从 Trace 生成、查询和删除派生评测集，导入外部 Skill 分数，读取已保存的静态评测记录。质量报告读取实际指标及已保存的轨迹评分。评测配置支持重新解析和路由补齐，普通实验可重跑用例或重算有固定输出的单项评分。 | 验证跨实例读回、有效的 0 分、质量明细与轨迹结果关联、模型超时、任务接管和迟到结果拦截。重算单项时读原实验固定的证据，保留其他结果及人工评分。 |
| 诊断 | 创建和读取主 Agent 或子 Agent 的执行诊断会话。仅使用所属 Span，模型答复保存后通过 SSE 返回。 | 同一幂等键的重放、变更请求冲突、非法 Span 拒绝和跨实例读取历史。 |
| 优化 | 独立 Skill 会话、静态检查优化点、计划、模型草稿和草稿采纳。 | 采纳在同一事务激活新版本、清除草稿并保留消息。并发采纳只产生一个版本。通用候选复测及实验问题聚合继续列在契约上。 |
| 平台及设备 | 独立账号登录、首登改密、更新和停用账号、项目权限与成员读取。 | 验证普通成员隔离、跨实例会话撤销、并发改密和稳定分页。 |

| 当时剩余模块 | 数量 | 主要入口 |
| --- | ---: | --- |
| 观测及基础设施诊断 | 19 | 推理采集、执行指标关联、采集模型代理、OpenCode 目录同步、删除运行和 Agent |
| 评测 | 27 | 通用评测作业、实验删除及用例变更、Benchmark 样本生成、触发分析和 A/B 等专项评测 |
| 优化 | 9 | 通用候选管理和复测、工作台候选同步、企业 Skill 同步 |
| 平台及设备 | 25 | 组织和 IDaaS 登录、任务模型代理、运行时互动、故障注入 |

目标环境要单独验证正式模型和评分质量、现场 Goal Plus 采集器及 Pi Trace、企业组织登录和 IDaaS、官方 Benchmark 的实际设备和运行镜像。

#### 关闭 Mock 的最终迁移

该批完成余下 80 个操作的真实服务接线。此前按 HTTP 方法和路径共登记 352 项业务操作。一个路径的不同参数可能进入不同业务分支，联调 Mock 仅通过显式开关启用。

集中回归通过 PostgreSQL + ClickHouse 系统测试 45 项、仓库单测 273 项和 Web 单测 14 项，两端类型检查及 Web 生产构建均通过。外部协议使用本地服务验收，涉及执行的用例运行了实际 OpenCode 或独立 Worker 进程。浏览器页面和生产部署留待独立验收。

| 模块 | 操作数 | 验证范围 |
| --- | ---: | --- |
| 观测及基础设施诊断 | 19 | 推理源真实 HTTP 拉取和 OTLP 推送、ClickHouse 历史与导出、来源诊断、执行关联、模型 SSE、OpenCode Skill 同步、删除和混合回执隔离 |
| 评测 | 27 | 通用作业评分和取消、实验删除与 Trace 用例增删、Benchmark 样本落库、触发分析、工作台触发评测以及两个固定 Skill 版本的灰度执行和单项重评 |
| 优化 | 9 | 从实际诊断生成候选、草稿同步、候选列表和差异、静态或同配置复测、固定证据比对、事务发布及放弃、企业 ZIP 同步与跨实例读回 |
| 平台及设备 | 25 | 组织和 OpenID Connect 登录、OpenCode V1 交互回复、任务模型请求和 Trace 归档、可靠性 Worker 状态与实际进程、租约接管和运行报告 |

对照表标注各操作所支持的执行类型。身份租户的准入规则、企业 Skill 发布端点、正式模型行为与官方 Benchmark、可靠性运行器及真机都应在目标环境使用对应凭据验收。Trace 删除立即阻止新的实时读取，ClickHouse 异步清理。已经固定的历史评测快照按原证据引用保留。

#### 基线业务分支复验

| 能力 | 迁移结果 |
| --- | --- |
| 实验与批量评测 | 普通实验可选择登记的 OpenCode 设备及其上报模型。批量评测支持固定评测集版本、执行所选用例、保存输出、自动打分和仅重评。 |
| 轨迹评测 | 独立和实验式评测均可选用已发布的自定义 LLM 评估器，追加沿用同一版本。 |
| 工作台 A/B | 选择固定的 Skill 版本、评测集用例或已有 Trace 的输入。分别运行和评分，沿用普通实验报告及单侧用例重跑。 |
| 观测与评测配置 | Trace、指标和 Langfuse 接收 OTLP Protobuf。修改最终结果同时登记重评任务，原始 Trace 保留。评测配置可提取 PDF 文本。 |
| Benchmark | 子用例诊断读取已保存的真实评分和产物，报告支持静态 HTML 预览及原件下载。 |
| 平台就绪 | 新增 `GET /ready` 检查两库及所需表，`GET /health` 用于进程存活检查。部署时由单个进程先执行迁移。 |

本轮通过仓库单测 284 项、Web 单测 14 项和 PostgreSQL + ClickHouse 系统测试 32 项，两端类型检查及 Web 生产构建均通过。系统测试包含未迁移空库、两库分别停机和恢复、跨实例读回重评结果及实验。关闭 Mock 的 Chrome 复验覆盖中英文切换、批量评测集执行、指定设备和模型执行、PDF 上传和文本回读，以及工作台选择指定评估器运行 A/B 并查看两组得分。

### 单独登记的入口与合并关系

| 范围 | 新版方法和路径 | 存量来源或触发入口 | 迁移状态 |
| --- | --- | --- | --- |
| 部署 · 平台基础服务 | `GET /ready` | 负载均衡及部署探针 | 仅在两库和所需表可访问时返回 200。 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/versions` | `GET /api/evaluation-assets` 的评估器版本，评估器详情页 | 查看版本与历史 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/publications` | `POST /api/evaluation-assets` 的评估器发布，评估器详情页 | 固定发布版本 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/agent-versions` | `GET /api/evaluation-assets?kind=agent`，Agent 概览卡片 | 按平台和名称读取登记历史 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/agent-evaluation-versions.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/agent-versions` | `POST /api/evaluation-assets` 的 `agent-publish`，Agent 概览卡片 | 追加外部 Agent 评测版本 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/agent-evaluation-versions.openapi.json) |
| 页面/平台 · 评测 | `PATCH /v1/projects/{projectId}/evaluation/datasets/{datasetId}` | 评测集详情保存 | 以评测集 ID 更新指定版本 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/evaluators` | 评估器目录及新建实验页 | 查询可选评估器 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `PUT /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cancellation` | 实验详情停止运行 | 当前新版停止入口 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/execution-targets` | 新建实验页选择 OpenCode 或设备 | 查询可选执行目标和普通实验的并发、单用例超时范围及默认值。新建计划保存选值，历史计划缺省时按并发 1、单用例 120 秒执行。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/experiments/{experimentId}/cases/{caseId}/diagnoses` | `GET /api/experiments/[id]/cases/[caseId]/diagnoses` | 用例详情查看诊断历史 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/experiments/{experimentId}/cases/{caseId}/diagnoses` | `POST /api/experiments/[id]/cases/[caseId]/diagnoses` | 用例详情预检与发起诊断 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces` | `OPTIONS /api/public/otel/v1/traces` | Langfuse SDK 上报预检 · [已有实现](../../../apps/server/rest-interfaces/observation/langfuse-otlp.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces` | `POST /api/public/otel/v1/traces` | 安装页提供 SDK 配置模板 · [已有实现](../../../apps/server/rest-interfaces/observation/langfuse-otlp.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/submissions/{artifactId}/content` | 独立评分进程下载已登记的运行提交物 | [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | 设备命令 WebSocket（`benchmark.execute`） | 登记设备接收 Benchmark 命令和回传进度及结果 | [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/traces/{traceId}` | Trace 详情、诊断引用 Span | 当前新版 Trace 查询 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/traces/{traceId}/collaboration` | 从 Trace 打开原生 Agent 调用关系图，按 Span 返回来源步骤。 | [Trace 原生协作契约](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 设备/外部 · 观测 | `GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}` | 新版上报回执查询 | 读取归档结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 设备/外部 · 观测 | `GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}/raw` | 新版原始数据读取 | 读取指定归档批次 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/runs/from-trace` | `POST /api/diagnosis-runs/from-trace`，Trace 调试报告中发起诊断 | 固定本次报告证据，创建可读的诊断记录 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |

## 新旧接口覆盖总表

<details><summary>展开典型合并与拆分关系图</summary>

```mermaid
flowchart LR
  A["33 个旧安装与下载操作"] --> I["生成安装器"]
  A --> F["按登记键下载资源"]
  S["Skill 生成会话列表"] --> L["仅支持 kind=generator"]
  C["平台登记命令"] --> P["WebSocket 推送"]
  R["旧状态上报 / 控制服务回执"] --> K["WebSocket ACK 确认已持久保存"]
  R --> B["WebSocket PROGRESS 和 RESULT"]
  E["旧实验删除"] --> D["草稿回滚"]
  E --> T["停止执行后删除"]
  O["已有 OTLP 上报能力"] --> H["项目的观测上报接口"]
```

</details>

| 调用方 · 模块 | 新版入口 | 对应旧操作与源码 | 处置与验收 |
| --- | --- | --- | --- |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/agents` | `GET /api/agents` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/agents/page.tsx#L476) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agents/route.ts#L116) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `DELETE /v1/projects/{projectId}/observation/agents/{id}` | `DELETE /api/agents/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/agents/page.tsx#L457) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agents/%5Bid%5D/route.ts#L26) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/dashboard/stats` | `GET /api/dashboard/stats` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/dashboard/stats/route.ts#L58) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-records.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/fleet/agent` | `GET /api/fleet/agent` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/dashboard/page.tsx#L1366) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fleet/agent/route.ts#L30) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/fleet/breakdowns` | `GET /api/fleet/breakdowns` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/dashboard/page.tsx#L167) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fleet/breakdowns/route.ts#L59) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/fleet/reliability` | `GET /api/fleet/reliability` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/dashboard/page.tsx#L182) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fleet/reliability/route.ts#L27) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/fleet/trends` | `GET /api/fleet/trends` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/dashboard/page.tsx#L156) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fleet/trends/route.ts#L69) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json) |
| 页面/平台 · 观测 | `DELETE /v1/projects/{projectId}/observation/ingest/ras-events` | `DELETE /api/ingest/ras-events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/ras-events/route.ts#L127) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/ingest/ras-events` | `GET /api/ingest/ras-events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/ras-events/route.ts#L69) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/collaborations` | `GET /api/observe/collaborations` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/collaborations/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/collaborations.openapi.json) |
| 页面/平台 · 观测 | `POST /v1/projects/{projectId}/observation/collaborations/relink` | `POST /api/observe/collaborations/relink` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/collaborations/relink/route.ts#L22) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/collaborations.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/collaborations/{collaborationId}` | `GET /api/observe/collaborations/[collaborationId]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/collaborations/%5BcollaborationId%5D/route.ts#L22) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/collaborations.openapi.json) |
| 页面/平台 · 观测 | `DELETE /v1/projects/{projectId}/observation/data` | `DELETE /api/observe/data` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/data/route.ts#L658) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-records.openapi.json) |
| 页面/平台 · 观测 | `PATCH /v1/projects/{projectId}/observation/data` | `PATCH /api/observe/data` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/data/route.ts#L714) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-records.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/executions/{executionId}/reliability` | `GET /api/observe/executions/[executionId]/reliability` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L268) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/reliability/route.ts#L26) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-evidence.openapi.json) |
| 页面/平台 · 观测 | `DELETE /v1/projects/{projectId}/observation/executions/{executionId}/tags` | `DELETE /api/observe/executions/[executionId]/tags` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L2340) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/tags/route.ts#L79) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-tags.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/executions/{executionId}/tags` | `GET /api/observe/executions/[executionId]/tags` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/tags/route.ts#L39) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-tags.openapi.json) |
| 页面/平台 · 观测 | `POST /v1/projects/{projectId}/observation/executions/{executionId}/tags` | `POST /api/observe/executions/[executionId]/tags` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L2341) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/tags/route.ts#L64) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-tags.openapi.json) |
| 页面/平台 · 观测 | `PUT /v1/projects/{projectId}/observation/executions/{executionId}/tags` | `PUT /api/observe/executions/[executionId]/tags` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/tags/route.ts#L49) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-tags.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/session` | `GET /api/observe/session` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/fault/page.tsx#L637) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/session/route.ts#L167) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/execution-evidence.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/task-stats` | `GET /api/observe/task-stats` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/task-stats/route.ts#L22) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-records.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/traces/{traceId}/export` | `GET /api/observe/traces/export` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/traces/export/route.ts#L27) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 观测 | `POST /v1/projects/{projectId}/observation/traces/imports` | `POST /api/observe/traces/import` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L951) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/traces/import/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/version-analysis/compare` | `GET /api/observe/version-analysis/compare` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/version-analysis/page.tsx#L366) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/version-analysis/compare/route.ts#L31) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/version-analysis/tags/{tagId}/traces` | `GET /api/observe/version-analysis/tags/[tagId]/traces` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/version-analysis/page.tsx#L408) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/version-analysis/tags/%5BtagId%5D/traces/route.ts#L33) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/tags` | `GET /api/tags` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L606) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/tags/route.ts#L31) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| 页面/平台 · 观测 | `POST /v1/projects/{projectId}/observation/tags` | `POST /api/tags` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L2358) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/tags/route.ts#L42) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| 页面/平台 · 观测 | `DELETE /v1/projects/{projectId}/observation/tags/{id}` | `DELETE /api/tags/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/version-management/page.tsx#L281) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/tags/%5Bid%5D/route.ts#L51) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| 页面/平台 · 观测 | `PUT /v1/projects/{projectId}/observation/tags/{id}` | `PUT /api/tags/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/version-management/page.tsx#L266) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/tags/%5Bid%5D/route.ts#L34) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/observation-data` | `GET /api/observe/data` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/fault/page.tsx#L263) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/data/route.ts#L233) | 建议的新地址 · 保留当前综合读取能力，先核对筛选、归属和各视图，再决定能否全部迁入 traces。 · [已有实现](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json) |
| 页面/平台 · 观测 | `GET /v1/projects/{projectId}/observation/traces` | 新增能力 | 契约稿 · TraceService_listTraces · 200 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 观测 | `POST /v1/projects/{projectId}/observation/traces/{traceId}/snapshots` | 新增能力 | 契约稿 · TraceService_freeze · 201 · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/config` | `GET /api/eval/config` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/route.ts#L57) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/config` | `POST /api/eval/config` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/route.ts#L69) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/config/backfill-routing` | `POST /api/eval/config/backfill-routing` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/backfill-routing/route.ts#L54) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/config/create` | `POST /api/eval/config/create` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/create/route.ts#L380) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/config/reparse` | `POST /api/eval/config/reparse` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/reparse/route.ts#L289) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/result-imports` | `POST /api/eval/evaluation` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/evaluation/route.ts#L32) | 导入外部给出的 Skill 分数 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/jobs` [契约](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) | `POST /api/eval/rejudge` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/rejudge/route.ts#L24) | 合并 · Trace 详情按 trace_rejudge 模式提交，按作业编号读取状态与结果 |
| 页面/平台 · 平台基础服务 | `GET /v1/projects/{projectId}/platform/model-config` | `GET /api/eval/settings` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/trigger/%5BskillName%5D/page.tsx#L252) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/settings/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/model-config` | `POST /api/eval/settings` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/config/ModelConfigManager.tsx#L235) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/settings/route.ts#L34) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/model-config/test` | `POST /api/eval/settings/test` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/config/ModelConfigManager.tsx#L198) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/settings/test/route.ts#L32) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/terminate-all` | `POST /api/eval/terminate-all` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L1325) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/terminate-all/route.ts#L37) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/trajectory/results` | `DELETE /api/eval/trajectory/results` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L4380) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/results/route.ts#L109) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/trajectory/results` | `GET /api/eval/trajectory/results` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/results/route.ts#L149) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/trajectory/results/{id}` | `GET /api/eval/trajectory/results/[id]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/results/%5Bid%5D/route.ts#L80) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `PATCH /v1/projects/{projectId}/evaluation/trajectory/run` | `PATCH /api/eval/trajectory/run` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/run/route.ts#L948) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/trajectory/run` | `POST /api/eval/trajectory/run` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/run/route.ts#L579) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/trajectory/runs` | `DELETE /api/eval/trajectory/runs` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/runs/route.ts#L77) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/trajectory/runs` | `GET /api/eval/trajectory/runs` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/trajectory/runs/route.ts#L151) | 迁移路径，已有实现 · [REST 契约](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/jobs` | `POST /api/evaluation/cancel` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/evaluation/cancel/route.ts#L21) | 按 `traceId` 查在办评测后调用作业取消接口 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/eval-results` | `GET /api/experiments/eval-results` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L679) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/eval-results/route.ts#L74) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/eval-runs` | `GET /api/experiments/eval-runs` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L255) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/eval-runs/route.ts#L42) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/eval-traces` | `POST /api/experiments/eval-traces` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L1127) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/eval-traces/route.ts#L196) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | `DELETE /api/skill-eval/trigger/[skillName]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/route.ts#L132) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | `GET /api/skill-eval/trigger/[skillName]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L1176) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/route.ts#L41) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | `POST /api/skill-eval/trigger/[skillName]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/trigger/%5BskillName%5D/page.tsx#L476) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/route.ts#L85) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/draft` | `POST /api/skill-eval/trigger/[skillName]/draft` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/trigger/%5BskillName%5D/page.tsx#L527) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/draft/route.ts#L90) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run` | `POST /api/skill-eval/trigger/[skillName]/run` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L2417) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/run/route.ts#L151) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run/{runId}/cancel` | `POST /api/skill-eval/trigger/[skillName]/run/[runId]/cancel` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/trigger/%5BskillName%5D/page.tsx#L396) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/run/%5BrunId%5D/cancel/route.ts#L36) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/runs` | `GET /api/skill-eval/trigger/[skillName]/runs` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L1179) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/runs/route.ts#L27) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/upload` | `POST /api/skill-eval/trigger/[skillName]/upload` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/trigger/%5BskillName%5D/page.tsx#L574) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-eval/trigger/%5BskillName%5D/upload/route.ts#L40) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments` | `GET /api/skill-workbench/skills/[name]/experiments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/ExperimentPanel.tsx#L91) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/experiments/route.ts#L33) | 按 Skill 正式版本查询实验、可用评测集和执行目标 · [已有实现](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments` | `POST /api/skill-workbench/skills/[name]/experiments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1650) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/experiments/route.ts#L52) | 以正式版本创建实验，不接受 `sessionId` · [已有实现](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/trigger-datasets` | `POST /api/skill-workbench/skills/[name]/trigger-datasets` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1052) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/trigger-datasets/route.ts#L22) | 可传 `datasetName` 指定名称（1～50 字符），传 `skillVersion` 指定生成用例所用的正整数版本，省略时使用启用版本。评测集用 `skill-version:<版本号>` 标签记录所选版本，供后续评测默认选择 · [已有实现](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations` | `GET /api/skill-workbench/skills/[name]/versions/[version]/evaluations` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L684) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/versions/%5Bversion%5D/evaluations/route.ts#L31) | 查看指定正式版本的静态评测，不接受 `sessionId` · [已有实现](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations` | `POST /api/skill-workbench/skills/[name]/versions/[version]/evaluations` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L722) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/versions/%5Bversion%5D/evaluations/route.ts#L62) | 使用 `formalAsset=true` 评测正式版本，不接受 `sessionId` · [已有实现](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/user-evaluators` | `GET /api/user-evaluators` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/metrics/evaluators/%5Bid%5D/page.tsx#L64) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/user-evaluators/route.ts#L69) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `PUT /v1/projects/{projectId}/evaluation/user-evaluators` | `PUT /api/user-evaluators` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/metrics/evaluators/%5Bid%5D/page.tsx#L71) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/user-evaluators/route.ts#L88) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/user-evaluators/skill-imports` | `POST /api/user-evaluators/skill-imports` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/user-evaluators/skill-imports/route.ts#L40) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/user-evaluators/skill-imports/{importToken}/files` | `GET /api/user-evaluators/skill-imports/[importToken]/files` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/user-evaluators/skill-imports/%5BimportToken%5D/files/route.ts#L21) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/skills/{name}/files` | `GET /api/user-evaluators/[evaluatorId]/skills/[name]/files` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/user-evaluators/%5BevaluatorId%5D/skills/%5Bname%5D/files/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/datasets` | `GET /api/agent-datasets` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L616) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/route.ts#L49) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `PATCH /v1/projects/{projectId}/evaluation/datasets/{datasetId}` [契约](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) | `PATCH /api/agent-datasets` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/DatasetItemsPage.tsx#L474) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/route.ts#L169) | 合并 · 编辑页带评测集 ID、If-Match 与幂等键提交该版本 |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/datasets` | `POST /api/agent-datasets` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1471) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/route.ts#L88) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/datasets/backflow` | `POST /api/agent-datasets/backflow` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/TraceBackflowDialog.tsx#L393) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/backflow/route.ts#L60) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/datasets/deletions/{deletionId}` | `GET /api/agent-datasets/deletions/[deletionId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/TraceDatasetFlow.tsx#L43) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/deletions/%5BdeletionId%5D/route.ts#L21) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/datasets/generation-options` | `GET /api/agent-datasets/generation-options` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/TraceDatasetFlow.tsx#L132) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/generation-options/route.ts#L23) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/datasets/trace-drafts` | `POST /api/agent-datasets/trace-drafts` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/TraceBackflowDialog.tsx#L210) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/trace-drafts/route.ts#L26) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/datasets/trace-generation` | `POST /api/agent-datasets/trace-generation` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/TraceDatasetFlow.tsx#L202) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/trace-generation/route.ts#L21) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}` | `DELETE /api/agent-datasets/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/AgentDatasetCenter.tsx#L486) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/%5Bid%5D/route.ts#L68) | 普通评测集删除后从列表及最新版本入口移除，保留已有实验引用的版本及操作回执。 · [普通集已接真实存储，生成集已接可选 Mock](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}` | `GET /api/agent-datasets/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/AgentDatasetCenter.tsx#L396) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/%5Bid%5D/route.ts#L36) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation` | `DELETE /api/agent-datasets/[id]/generation` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/TraceDatasetFlow.tsx#L87) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/%5Bid%5D/generation/route.ts#L26) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation` | `GET /api/agent-datasets/[id]/generation` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/AgentDatasetCenter.tsx#L379) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/%5Bid%5D/generation/route.ts#L21) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/datasets/{datasetId}/generation/cancel` | `POST /api/agent-datasets/[id]/generation/cancel` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/%5Bid%5D/generation/cancel/route.ts#L21) | 建议的新地址 · 评测集与生成任务；保留 Case、数据来源及共享资产的访问规则。 · [已接真实实现](../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/configs/{configId}/status` | `GET /api/eval/config/status` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skills/page.tsx#L62) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/status/route.ts#L24) | 建议的新地址 · 按配置读取解析进度、参考答案、路由锚点与关键动作。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json)；旧 check_login、check_org 分支合并至 `GET /v1/auth/login-mode` |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/evaluations/{evaluationId}` | `GET /api/evaluation/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/evaluation/%5Bid%5D/page.tsx#L42) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/evaluation/%5Bid%5D/route.ts#L26) | 建议的新地址 · 历史评估详情：关联 Skill、Execution、issues 及严重度统计；不能用任务状态替代。 · [已接工作台静态评测记录](../../../apps/server/rest-interfaces/evaluation/evaluation-record.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments` | `GET /api/experiments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/experiments/page.tsx#L141) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/route.ts#L108) | 契约稿 · ListExperiments · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments` | `POST /api/experiments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1713) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/route.ts#L206) | 契约稿 · ExperimentService_create · 201；契约需补 · 创建草稿；补齐已有 Trace、生成 Trace、Benchmark 就绪状态及约束。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/execution-targets?view=agents` [契约](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) | `GET /api/experiments/agents` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L770) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/agents/route.ts#L31) | 合并 · 向导以账号可用范围查询已登记 Agent，并保留设备执行目标查找 |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/cancellations` | `GET /api/experiments/cancellations` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/DeleteExperimentButton.tsx#L88) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/cancellations/route.ts#L21) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/environment-preparations` | `POST /api/experiments/environment-preparations` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/environment-preparations/route.ts#L24) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/environment-preparations/{taskId}` | `GET /api/experiments/environment-preparations/[taskId]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/environment-preparations/%5BtaskId%5D/route.ts#L24) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/observation/observation-data?view=experiment&scope=main` [契约](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json) | `GET /api/experiments/traces` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/AddExperimentCasesDialog.tsx#L116) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/traces/route.ts#L59) | 合并 · 按已有 Trace 选择，显示实验需要的模型、输入和最终输出 |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}` | `DELETE /api/experiments/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1700) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/route.ts#L1003) | 建议的新地址 · 仅回滚草稿；原子处理绑定的灰度任务，已启动返回 409。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}` | `GET /api/experiments/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentCaseDetail.tsx#L514) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/route.ts#L99) | 建议的新地址 · 返回实验配置、进度和详情页所需字段，支持 Case 分页、按 ID 查找与定位。report 另供报告使用。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `PATCH /v1/projects/{projectId}/evaluation/experiments/{experimentId}` | `PATCH /api/experiments/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentDetail.tsx#L394) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/route.ts#L952) | 建议的新地址 · 每次只改一项：实验改名（1～120 字符）或关闭 watchMode。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases` | `POST /api/experiments/[id]/cases` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/AddExperimentCasesDialog.tsx#L167) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/cases/route.ts#L46) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}` | `DELETE /api/experiments/[id]/cases/[caseId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L2259) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/cases/%5BcaseId%5D/route.ts#L22) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}/retry` | `POST /api/experiments/[id]/cases/[caseId]/retry` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentCaseDetail.tsx#L567) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/cases/%5BcaseId%5D/retry/route.ts#L106) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments` | `GET /api/experiments/[id]/comments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentCaseDetail.tsx#L498) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/comments/route.ts#L37) | 契约稿 · ListExperimentComments · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments` | `POST /api/experiments/[id]/comments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/EvalComments.tsx#L88) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/comments/route.ts#L70) | 契约稿 · CreateExperimentComment · 201 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}/comments/{commentId}` | `DELETE /api/experiments/[id]/comments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/EvalComments.tsx#L109) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/comments/route.ts#L116) | 契约稿 · DeleteExperimentComment · 204 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/copies` | `POST /api/experiments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1713) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/route.ts#L206) | 建议的新地址 · 按源实验保存的配置创建副本。检查调用方能否访问源实验，并验证 201、404 和 409 三种响应。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}` [契约](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) | `DELETE /api/experiments/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1700) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/route.ts#L1003) | 合并 · 实验详情按 ID 删除。仍在运行时先取消，再按删除结果重读列表 |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}/report` | 新增能力 | 契约稿 · ExperimentService_report · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/rescan` | `POST /api/experiments/[id]/rescan` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/rescan/route.ts#L25) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `PATCH /v1/projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}` | `PATCH /api/experiments/[id]/results/[resultId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentCaseDetail.tsx#L335) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/results/%5BresultId%5D/route.ts#L32) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}/retry` | `POST /api/experiments/[id]/results/[resultId]/retry` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentCaseDetail.tsx#L549) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/results/%5BresultId%5D/retry/route.ts#L28) | 建议的新地址 · 实验资源；保留原操作的状态约束、查询选项及可见范围。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/runs` | `POST /api/experiments/[id]/run` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/ExperimentWizard.tsx#L1823) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/experiments/%5Bid%5D/run/route.ts#L61) | 契约稿 · ExperimentService_start · 202；契约需补 · 补设备、并发、已启动状态、重复提交及取消交错。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skills/{name}/benchmark-generate` | `POST /api/skills/[id]/benchmark-generate` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/skill-detail/page.tsx#L388) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/benchmark-generate/route.ts#L24) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/optimization/skills/logs?skillName={name}&version={version}` [契约](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) | `GET /api/skills/[id]/runs` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillCatalogV2.tsx#L2676) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/runs/route.ts#L62) | 合并 · Skill 详情与执行历史共享按 Skill 及版本筛选的运行记录 |
| 页面/平台 · 评测 | `POST /v1/projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluate` | `POST /api/skills/[id]/versions/[version]/evaluate` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L2440) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/evaluate/route.ts#L29) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 评测 | `GET /v1/projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluation-summary` | `GET /api/skills/[id]/versions/[version]/evaluation-summary` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L1119) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/evaluation-summary/route.ts#L29) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/batch-tasks` | `POST /api/debug/batch-tasks` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L408) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/batch-tasks/route.ts#L49) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-batches.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}` | `GET /api/debug/batch-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L937) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/batch-tasks/%5BtaskId%5D/route.ts#L99) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-batches.openapi.json) |
| 页面/平台 · 诊断 | `PATCH /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}` | `PATCH /api/debug/batch-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L395) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/batch-tasks/%5BtaskId%5D/route.ts#L130) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-batches.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}` | `POST /api/debug/batch-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L1240) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/batch-tasks/%5BtaskId%5D/route.ts#L186) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-batches.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/execute` | `POST /api/debug/execute` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L1001) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/execute/route.ts#L65) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/execute/{jobId}` | `GET /api/debug/execute/[jobId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L1040) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/execute/%5BjobId%5D/route.ts#L39) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/grayscale-tasks` | `POST /api/debug/grayscale-tasks` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/GrayscaleEvaluation.tsx#L1517) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/grayscale-tasks/route.ts#L189) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | `GET /api/debug/grayscale-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/GrayscaleEvaluation.tsx#L2053) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/grayscale-tasks/%5BtaskId%5D/route.ts#L3217) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `PATCH /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | `PATCH /api/debug/grayscale-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/eval/GrayscaleEvaluation.tsx#L1470) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/grayscale-tasks/%5BtaskId%5D/route.ts#L3627) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | `POST /api/debug/grayscale-tasks/[taskId]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L2344) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/grayscale-tasks/%5BtaskId%5D/route.ts#L3316) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/history` | `GET /api/debug/history` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/history/route.ts#L20) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/history` | `POST /api/debug/history` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/history/route.ts#L47) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 诊断 | `DELETE /v1/projects/{projectId}/diagnosis/history/{id}` | `DELETE /api/debug/history/[id]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/history/%5Bid%5D/route.ts#L20) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 诊断 | `DELETE /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis` | `DELETE /api/observe/executions/[executionId]/agent-debug` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/agent-debug/route.ts#L147) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis` | `GET /api/observe/executions/[executionId]/agent-debug` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/AgentDebugCard.tsx#L224) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/agent-debug/route.ts#L46) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis` | `POST /api/observe/executions/[executionId]/agent-debug` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/AgentDebugCard.tsx#L301) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/agent-debug/route.ts#L73) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis/skills-analysis` | `GET /api/observe/executions/[executionId]/agent-debug/skills-analysis` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/AgentDebugCard.tsx#L243) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/agent-debug/skills-analysis/route.ts#L47) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis/skills-analysis` | `POST /api/observe/executions/[executionId]/agent-debug/skills-analysis` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/AgentDebugCard.tsx#L374) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/agent-debug/skills-analysis/route.ts#L84) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/analyze-match` | `GET /api/observe/executions/[executionId]/analyze-match` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/analyze-match/route.ts#L227) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/analyze-match` | `POST /api/observe/executions/[executionId]/analyze-match` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L1375) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/executions/%5BexecutionId%5D/analyze-match/route.ts#L69) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/debug-tasks` | `GET /api/debug/batch-tasks` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L349) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/batch-tasks/route.ts#L22)<br>`GET /api/debug/grayscale-tasks` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L1420) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/grayscale-tasks/route.ts#L149) | 契约稿 · ListDebugTasks · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/runs` | 新增能力 | 契约稿 · DiagnosisService_analyze · 202 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}` | 新增能力 | 契约稿 · DiagnosisService_get · 200 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json) |
| 页面/平台 · 诊断 | `GET /v1/projects/{projectId}/diagnosis/sessions` | `GET /api/fault/diagnosis/session` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/fault/page.tsx#L642) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault/diagnosis/session/route.ts#L22) | 建议的新地址 · 诊断会话及流式输出，保留会话标识、事件格式与结束条件。 · [已有实现](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/sessions` | `POST /api/fault/diagnosis/session` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault/diagnosis/session/route.ts#L65) | 建议的新地址 · 诊断会话及流式输出，保留会话标识、事件格式与结束条件。 · [已有实现](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json)；首次提问先建立会话，后续复用流式消息地址 |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/streams` | `POST /api/fault/diagnosis/stream` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/fault/page.tsx#L724) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault/diagnosis/stream/route.ts#L312) | 建议的新地址 · 诊断会话及流式输出，保留会话标识、事件格式与结束条件。 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/diagnosis-conversation.openapi.json) |
| 页面/平台 · 诊断 | `POST /v1/projects/{projectId}/diagnosis/skill-library/{name}/analysis-diagnosis` | `POST /api/skills/by-name/[name]/analysis-diagnosis` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/page.tsx#L2297) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/%5Bname%5D/analysis-diagnosis/route.ts#L37) | 建议的新地址 · 继续按名称查找；核对来源、可见性及此操作特有的返回值。 · [已有实现](../../../apps/server/rest-interfaces/diagnosis/debug-workbench.openapi.json) |
| 页面/平台 · 优化 | `DELETE /v1/projects/{projectId}/optimization/skill-generator/attachments` | `DELETE /api/skill-generator/attachments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L617) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/attachments/route.ts#L85) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/attachments` | `GET /api/skill-generator/attachments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L576) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/attachments/route.ts#L74) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-generator/attachments` | `POST /api/skill-generator/attachments` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L595) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/attachments/route.ts#L37) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-generator/chat` | `POST /api/skill-generator/chat` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L787) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/chat/route.ts#L53) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/verification` | `POST /api/skills/by-name/[name]/versions/[version]/verification` | 将待外部验证版本登记为通过或失败。不自动激活；仅通过后可激活。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-generator/chat/stop` | `POST /api/skill-generator/chat/stop` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/runtime-provider.tsx#L214) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/chat/stop/route.ts#L20) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/download/{sessionId}` | `GET /api/skill-generator/download/[sessionId]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/download/%5BsessionId%5D/route.ts#L43) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/files/content` | `GET /api/skill-generator/files/content` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/files/content/route.ts#L31) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `PUT /v1/projects/{projectId}/optimization/skill-generator/files/content` | `PUT /api/skill-generator/files/content` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/files/content/route.ts#L53) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/files/download` | `GET /api/skill-generator/files/download` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/files/download/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/files/info` | `GET /api/skill-generator/files/info` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/files/info/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/files/list` | `GET /api/skill-generator/files/list` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/files/list/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-sessions?kind=generator` | `GET /api/skill-generator/sessions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L538) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/sessions/route.ts#L22)<br>`GET /api/skill-opt/sessions` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/route.ts#L31)<br>`GET /api/skill-workbench/sessions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L343) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/route.ts#L27) | 只返回生成会话，原 `opt`、`workbench` 类型已停用 · [生成契约](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-generator/sessions` | `POST /api/skill-generator/sessions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L665) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/sessions/route.ts#L48) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `DELETE /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}` | `DELETE /api/skill-generator/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L716) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/sessions/%5Bid%5D/route.ts#L83) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}` | `GET /api/skill-generator/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L689) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/sessions/%5Bid%5D/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `PATCH /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}` | `PATCH /api/skill-generator/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L734) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-generator/sessions/%5Bid%5D/route.ts#L49) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills` [契约](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json)<br>`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}?includeFiles=true` [契约](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) | `GET /api/skill-management/skills` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L270) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-management/skills/route.ts#L28) | 合并 · 分页和来源筛选复用 Skill 列表，带文件的版本快照用于预览和版本核对 |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-opt/chat` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L679) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/chat/route.ts#L90) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-opt/plan` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L945) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/plan/route.ts#L277) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-opt/plan` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L975) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/plan/route.ts#L109) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `PATCH /api/skill-opt/plan/items/[id]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/plan/items/%5Bid%5D/route.ts#L38) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-opt/sessions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L411) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/route.ts#L68) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `DELETE /api/skill-opt/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L469) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/%5Bid%5D/route.ts#L85) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-opt/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L444) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/%5Bid%5D/route.ts#L28) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `PATCH /api/skill-opt/sessions/[id]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/%5Bid%5D/route.ts#L54) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-opt/sessions/[id]/iterations` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L897) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/%5Bid%5D/iterations/route.ts#L39) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-opt/sessions/[id]/iterations/[draftNumber]/apply` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L1480) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-opt/sessions/%5Bid%5D/iterations/%5BdraftNumber%5D/apply/route.ts#L49) | 旧对话和草稿流程已停用。可根据诊断或实验优化点[生成候选](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L401) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/route.ts#L40) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-workbench/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/GenerationConversation.tsx#L228) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/route.ts#L28) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `PATCH /api/skill-workbench/sessions/[id]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L466) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/route.ts#L49) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `PUT /api/skill-workbench/sessions/[id]/context` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L445) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/context/route.ts#L22) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-workbench/sessions/[id]/generation` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/GenerationConversation.tsx#L88) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/generation/route.ts#L26) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions/[id]/generation` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L754) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/generation/route.ts#L40) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-workbench/sessions/[id]/optimization` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/OptimizationConversation.tsx#L262) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/optimization/route.ts#L27) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions/[id]/optimization` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/OptimizationConversation.tsx#L407) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/optimization/route.ts#L41) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions/[id]/publish` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L830) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/publish/route.ts#L23) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skill-workbench/sessions/[id]/tasks` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/tasks/route.ts#L28) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions/[id]/tasks` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/tasks/route.ts#L49) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `POST /api/skill-workbench/sessions/[id]/upload` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L657) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/sessions/%5Bid%5D/upload/route.ts#L26) | 旧工作台会话已停用。生成操作见[独立生成页](../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations` | `GET /api/skill-workbench/skills/[name]/optimizations` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L517) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/optimizations/route.ts#L34) | 按版本查询候选，可按 `diagnosisId` 筛选或用 `downloadCandidate` 下载 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/candidates` | `POST /api/skill-workbench/skills/[name]/optimizations` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/optimizations/route.ts#L58) | 按诊断或实验优化点生成候选 · [优化契约](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/abandon` | `POST /api/skill-workbench/skills/[name]/optimizations/[recordId]/abandon` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L564) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/optimizations/%5BrecordId%5D/abandon/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/publish` | `POST /api/skill-workbench/skills/[name]/optimizations/[recordId]/publish` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skill-workbench/SkillWorkbenchShell.tsx#L602) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/optimizations/%5BrecordId%5D/publish/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{recordId}/retest` | `POST /api/skill-workbench/skills/[name]/optimizations/[recordId]/retest` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skill-workbench/skills/%5Bname%5D/optimizations/%5BrecordId%5D/retest/route.ts#L22) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) |
| 页面/平台 · 优化 | `DELETE /v1/projects/{projectId}/optimization/skills` | `DELETE /api/skills` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillCatalogV2.tsx#L3203) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/route.ts#L192) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills` | `GET /api/skills` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L617) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/route.ts#L28) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/by-name` | `GET /api/skills/by-name` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/skill-detail/page.tsx#L262) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/logs` | `GET /api/skills/logs` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/skill-detail/page.tsx#L302) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/logs/route.ts#L21) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/publish` | `POST /api/skills/publish` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L1282) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/publish/route.ts#L47) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/sync-enterprise` | `GET /api/skills/sync-enterprise` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/sync-enterprise/route.ts#L27) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/sync-enterprise` | `POST /api/skills/sync-enterprise` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillRegistry.tsx#L58) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/sync-enterprise/route.ts#L32) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/upload` | `POST /api/skills/upload` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillCatalogV2.tsx#L587) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/upload/route.ts#L34) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/candidates` | 新增能力 | 契约稿 · OptimizationService_propose · 201 · [已有实现](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/candidates/{candidateId}/retests` | 新增能力 | 契约稿 · OptimizationService_retest · 202 · [已有实现](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | 已停用 | `GET /api/skills/by-name/[name]/optimization-points` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/%5Bname%5D/optimization-points/route.ts#L38) | 旧优化点接口已停用。优化点由[评测实验](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json)中的诊断产生 |
| 页面/平台 · 优化 | 已停用 | `PATCH /api/skills/by-name/[name]/optimization-points/resolve` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-opt/%5Bname%5D/%5Bversion%5D/page.tsx#L837) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/%5Bname%5D/optimization-points/resolve/route.ts#L34) | 旧优化点接口已停用。优化点由[评测实验](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json)中的诊断产生 |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/by-name?name={name}&sourceOwner={owner}&previewVersion={version}` [契约](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) | `GET /api/skills/by-name/[name]/versions` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/%5Bname%5D/versions/route.ts#L22) | 合并 · 按名称和来源选取 Skill，在同一详情读取版本列表和预览版本 |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/files/{path}?sourceOwner={owner}` [契约](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) | `GET /api/skills/by-name/[name]/versions/[version]/files/[...path]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/by-name/%5Bname%5D/versions/%5Bversion%5D/files/%5B...path%5D/route.ts#L22) | 合并 · 通用版本文件接口以 sourceOwner 指定来源，保留文件预览 |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/activate` | `POST /api/skills/[id]/activate` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillCatalogV2.tsx#L2980) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/activate/route.ts#L23) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/toggle` | `POST /api/skills/[id]/toggle` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/toggle/route.ts#L22) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions` | `GET /api/skills/[id]/versions` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-eval/_batch/page.tsx#L628) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/route.ts#L95) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/versions` | `POST /api/skills/[id]/versions` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/route.ts#L23) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `DELETE /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}` | `DELETE /api/skills/[id]/versions/[version]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/route.ts#L23) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}` | `GET /api/skills/[id]/versions/[version]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/skill-detail/page.tsx#L277) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/route.ts#L115) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/download` | `GET /api/skills/[id]/versions/[version]/download` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/download/route.ts#L28) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/files/{path}` | `GET /api/skills/[id]/versions/[version]/files/[...path]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/files/%5B...path%5D/route.ts#L40) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/optimization.openapi.json) |
| 页面/平台 · 优化 | `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow` | `GET /api/skills/[id]/versions/[version]/parse-flow` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/parse-flow/route.ts#L76) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow` | `POST /api/skills/[id]/versions/[version]/parse-flow` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/skills/SkillCatalogV2.tsx#L3017) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/%5Bid%5D/versions/%5Bversion%5D/parse-flow/route.ts#L31) | 建议的新地址 · 按公开 Skill 名定位，验证 owner、版本、可见性与原操作一致。 · [已有实现](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/agent-ras/catalog` | `GET /api/agent-ras/catalog` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-ras/catalog/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/agent-ras/config` | `GET /api/agent-ras/config` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-ras/config/route.ts#L41) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json) |
| 页面/平台 · 平台基础服务 | `PUT /v1/platform/agent-ras/config` | `PUT /api/agent-ras/config` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-ras/config/route.ts#L75) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/agent/respond` | `POST /api/agent/respond` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skill-generator/page.tsx#L2825) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent/respond/route.ts#L37) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/agent-runtime/platform-agent-runtime.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/background-tasks` | `GET /api/background-tasks` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/background-tasks/route.ts#L49) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/agent-runtime/platform-agent-runtime.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/faults` | `GET /api/fault-injection/faults` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/faults/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/faults/{name}/skill` | `GET /api/fault-injection/faults/[name]/skill` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/faults/%5Bname%5D/skill/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/health` | `GET /api/fault-injection/health` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/health/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/health` [契约](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) | `GET /api/fault-injection/platforms` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/platforms/route.ts#L23) | 合并 · 平台就绪、Worker 清单和可用标识来自同一库存快照 |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/platforms/{platform}/agents` | `GET /api/fault-injection/platforms/[platform]/agents` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/platforms/%5Bplatform%5D/agents/route.ts#L36) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/platforms/{platform}/models` | `GET /api/fault-injection/platforms/[platform]/models` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/platforms/%5Bplatform%5D/models/route.ts#L35) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | WebSocket | `POST /api/fault-injection/runs/[runId]/collect-result` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/runs/%5BrunId%5D/collect-result/route.ts#L34) | 通过 fault.execute 的 RESULT 上报结果 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 页面/平台 · 平台基础服务 | — | `POST /api/fault-injection/runs/[runId]/rejudge` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/runs/%5BrunId%5D/rejudge/route.ts#L23) | 旧能力已停用 · 旧接口仅返回 410 FI_JUDGE_REMOVED。独立评判已停用，选择评估器并从实验入口发起 |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/runs/{runId}/trace` | `GET /api/fault-injection/runs/[runId]/trace` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/runs/%5BrunId%5D/trace/route.ts#L114) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/setup` | `GET /api/fault-injection/setup` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/setup/route.ts#L32) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/task/{taskId}` | `GET /api/fault-injection/task/[taskId]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/task/%5BtaskId%5D/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/fault-injection/task/{taskId}/rerun` | `POST /api/fault-injection/task/[taskId]/rerun` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/task/%5BtaskId%5D/rerun/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/fault-injection/tasks` | `GET /api/fault-injection/tasks` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/tasks/route.ts#L26) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/fault-injection/tasks` | `POST /api/fault-injection/tasks` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/tasks/route.ts#L42) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/fault-injection/tasks/delete` | `POST /api/fault-injection/tasks/delete` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/tasks/delete/route.ts#L23) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/fault-injection/tasks/stop` | `POST /api/fault-injection/tasks/stop` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/tasks/stop/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/guide` | `GET /api/guide` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/lib/client/use-user-guide.ts#L45) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/guide/route.ts#L38) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/quickstart/quickstart-guide.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/guide` | `POST /api/guide` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/lib/client/use-user-guide.ts#L81) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/guide/route.ts#L65) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/quickstart/quickstart-guide.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/modelconfig/pricing` | `GET /api/modelconfig/pricing` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/config/ModelPricingManager.tsx#L62) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/modelconfig/pricing/route.ts#L44) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) |
| 页面/平台 · 平台基础服务 | `PUT /v1/platform/modelconfig/pricing` | `PUT /api/modelconfig/pricing` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/config/ModelPricingManager.tsx#L93) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/modelconfig/pricing/route.ts#L82) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/reliability/clients` | `GET /api/reliability/clients` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/accessconfig/client/page.tsx#L285) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/clients/route.ts#L29) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `DELETE /v1/platform/reliability/clients/{clientId}/config` | `DELETE /api/reliability/clients/[clientId]/config` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/accessconfig/client/page.tsx#L511) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/clients/%5BclientId%5D/config/route.ts#L107) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/reliability/clients/{clientId}/config` | `GET /api/reliability/clients/[clientId]/config` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/accessconfig/client/page.tsx#L317) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/clients/%5BclientId%5D/config/route.ts#L52) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `PUT /v1/platform/reliability/clients/{clientId}/config` | `PUT /api/reliability/clients/[clientId]/config` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/accessconfig/client/page.tsx#L467) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/clients/%5BclientId%5D/config/route.ts#L70) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/reliability/clients/{clientId}/config/sync` | `POST /api/reliability/clients/[clientId]/config/sync` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/clients/%5BclientId%5D/config/sync/route.ts#L24) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/reliability/config-schemas/{platform}` | `GET /api/reliability/config-schemas/[platform]` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/accessconfig/client/page.tsx#L316) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/config-schemas/%5Bplatform%5D/route.ts#L26) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/platform/reliability/fault-modes` | `GET /api/reliability/fault-modes` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/DatasetItemsPage.tsx#L345) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/fault-modes/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/platform/reliability/install-tokens` | `POST /api/reliability/install-tokens` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/install-tokens/route.ts#L39) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json) |
| 页面/平台 · 平台基础服务 | `POST /v1/projects/{projectId}/clients/{clientId}/commands` | 新增能力 | 契约稿 · DeviceCommandService_enqueue · 202 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 页面/平台 · 平台基础服务 | `GET /v1/projects/{projectId}/clients/{clientId}/messages/{messageId}` | 新增能力 | 契约稿 · DeviceCommandService_getReceipt · 200 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/access/admin/accounts` | `GET /api/admin/accounts` | 查询管理员可操作的账号及状态。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/access/admin/accounts` | `POST /api/admin/accounts` | 新建账号与激活流程待定义。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/access/admin/accounts/batch` | `POST /api/admin/accounts/batch` | 批量建号与逐行结果待定义。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `DELETE /v1/access/admin/accounts/{username}` | `DELETE /api/admin/accounts/[username]` | 停用账号，保留历史业务归属。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/access/admin/accounts/{username}/reset-password` | `POST /api/admin/accounts/[username]/reset-password` | 管理员重置密码。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/session` | 新增 | 读取剩余毫秒数和空闲秒数。到期时再次检查以识别其他标签页的续期。项目令牌返回 204。 · [契约](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/auth/session` | 新增 | 同源交互触发 `AccountSessionLifetime.sessionRemainingMs(session, true)`。迁移 073 给本地及外部会话表添加可空的 `absolute_expires_at`。仅对有效账号会话更新 `expires_at`，取空闲截止时间与固定上限中较早的时间。旧会话无上限字段，保留原到期时间。 · [契约](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/password` | 旧页面基于当前会话区分首次设置与修改 | 根据当前会话返回密码操作模式。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/auth/password` | `POST /api/auth/password` | 首次设置或修改密码。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/access/admin/usage/access` | `GET /api/admin/usage/access` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/admin/usage/access/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/access/admin/usage/features/{featureKey}` | `GET /api/admin/usage/features/[featureKey]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/admin/usage/features/%5BfeatureKey%5D/route.ts#L25) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/access/admin/usage/summary` | `GET /api/admin/usage/summary` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/admin/usage/summary/route.ts#L24) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/auth/apikey` | `POST /api/auth/apikey` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/login/page.tsx#L132) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/auth/apikey/route.ts#L26) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/idaas-oauth/authorize` | `GET /api/auth/idaas-oauth/authorize` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/auth/idaas-oauth/authorize/route.ts#L34) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/idaas-oauth/callback` | `GET /api/auth/idaas-oauth/callback` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/auth/idaas-oauth/callback/route.ts#L54) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/auth/idaas-oauth/complete` | `POST /api/auth/idaas-oauth/complete` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/login/page.tsx#L94) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/auth/idaas-oauth/complete/route.ts#L41) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/organization` | `GET /api/auth/organization` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/login/page.tsx#L45) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/auth/organization/route.ts#L21) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/access/usage/events` | `POST /api/usage/events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/usage/events/route.ts#L29) | 迁移路径，保留业务行为 · [已有实现](../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/auth/login-mode` | `GET /api/eval/config/status` [前端](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/skills/page.tsx#L62) · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/eval/config/status/route.ts#L24) | 建议的新地址 · 登录前读取组织模式与跳转地址。 · [已有实现](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) |
| 页面/平台 · 身份与权限 | `POST /v1/projects/{projectId}/access/access-checks` | 新增能力 | 契约稿 · AccessService_authorize · 200 · [已有实现](../../../apps/server/rest-interfaces/project-auth/access.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/projects/{projectId}/access/identity` | 新增能力 | 契约稿 · AccessService_identity · 200 · [已有实现](../../../apps/server/rest-interfaces/project-auth/access.openapi.json) |
| 页面/平台 · 身份与权限 | `GET /v1/projects/{projectId}/access/members` | 新增能力 | 契约稿 · AccessService_members · 200 · [已有实现](../../../apps/server/rest-interfaces/project-auth/access.openapi.json) |
| 设备/外部 · 观测 | OTLP Logs | `OPTIONS /api/ingest/claude/context` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/claude/context/route.ts#L75) | Claude 上下文通过 OTLP Logs 事件 agent_insight.claude.context 上报 · [OTLP 契约](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | OTLP Logs | `POST /api/ingest/claude/context` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/claude/context/route.ts#L36) | Claude 上下文通过 OTLP Logs 事件 agent_insight.claude.context 上报 · [OTLP 契约](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/ingest/collaborations/events` | `OPTIONS /api/ingest/collaborations/events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/collaborations/events/route.ts#L23) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/ingest/collaborations/events` | `POST /api/ingest/collaborations/events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/collaborations/events/route.ts#L21) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/ingest/collaborations/sessions` | `POST /api/ingest/collaborations/sessions` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/collaborations/sessions/route.ts#L20) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | —（已停用） | `OPTIONS /api/ingest/goal-plus/v1/snapshots` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/goal-plus/v1/snapshots/route.ts#L153) | 专用快照上报已停用。通用 Trace 和协作上报沿用原有项目级入口。 |
| 设备/外部 · 观测 | —（已停用） | `POST /api/ingest/goal-plus/v1/snapshots` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/goal-plus/v1/snapshots/route.ts#L46) | 专用快照上报已停用。通用 Trace 和协作上报沿用原有项目级入口。 |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/ingest/upload` | `POST /api/ingest/openclaw/upload` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/upload/route.ts#L45)<br>`POST /api/ingest/upload` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/upload/route.ts#L45) | 交互按稳定会话编号写入 Trace；支持相同交互的重报。 · [真实实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/otlp/v1/traces` | `POST /api/ingest/opencode/session-complete` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/opencode/session-complete/route.ts#L20) | 由 OpenCode 采集端将结束状态编码进根 Span，与执行中数据走同一入口 · 200 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/logs` | `OPTIONS /api/ingest/otel/v1/logs` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/logs/route.ts#L127) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/logs` | `POST /api/ingest/otel/v1/logs` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/logs/route.ts#L38) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/metrics` | `OPTIONS /api/ingest/otel/v1/metrics` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/metrics/route.ts#L115) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/metrics` | `POST /api/ingest/otel/v1/metrics` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/metrics/route.ts#L32) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/traces` | `OPTIONS /api/ingest/otel/v1/traces` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/traces/route.ts#L232)<br>`OPTIONS /api/public/otel/v1/traces` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/traces/route.ts#L232) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/traces` | `POST /api/ingest/otel/v1/traces` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/traces/route.ts#L85)<br>`POST /api/public/otel/v1/traces` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/otel/v1/traces/route.ts#L85) | Observation_acceptOtlp · 202，返回持久化批次回执，支持 OTLP JSON 和 Protobuf · [已有实现](../../../apps/server/rest-interfaces/observation/observation.openapi.json) |
| 设备/外部 · 观测 | `OPTIONS /v1/projects/{projectId}/observation/ingest/ras-events` | `OPTIONS /api/ingest/ras-events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/ras-events/route.ts#L164) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/ingest/ras-events` | `POST /api/ingest/ras-events` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/ras-events/route.ts#L33) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `GET /v1/projects/{projectId}/observation/ingest/sync/manifest` | `GET /api/ingest/sync/manifest` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/sync/manifest/route.ts#L24) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 观测 | `POST /v1/projects/{projectId}/observation/ingest/sync/opencode` | `POST /api/ingest/sync/opencode` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/sync/opencode/route.ts#L44) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json) |
| 设备/外部 · 产物 | `POST /v1/projects/{projectId}/artifacts` | Benchmark 已有的 multipart 上传接口 | 设备上传原始文件，通过资源凭据关联执行或评分运行 · [统一上传契约](../../../apps/server/rest-interfaces/foundation/storage/artifact-upload.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/artifacts` | `POST /api/benchmark/v1/artifacts` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/artifacts/route.ts#L26) | 已有调用方的 multipart 兼容路径 · [Benchmark REST 契约](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/benchmark/artifacts/{artifactId}/content` | `GET /api/benchmark/v1/artifacts/[artifactId]/content` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/artifacts/%5BartifactId%5D/content/route.ts#L29) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts` | `POST /api/benchmark/v1/evaluations/[evaluationId]/artifacts` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/evaluations/%5BevaluationId%5D/artifacts/route.ts#L25) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts/{artifactId}/content` | `GET /api/benchmark/v1/evaluations/[evaluationId]/artifacts/[artifactId]/content` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/evaluations/%5BevaluationId%5D/artifacts/%5BartifactId%5D/content/route.ts#L24) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/complete` | `POST /api/benchmark/v1/evaluations/[evaluationId]/complete` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/evaluations/%5BevaluationId%5D/complete/route.ts#L25) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/progress` | `POST /api/benchmark/v1/evaluations/[evaluationId]/progress` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/evaluations/%5BevaluationId%5D/progress/route.ts#L25) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/benchmark/experiments/{experimentId}` | `GET /api/benchmark/v1/experiments/[experimentId]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/experiments/%5BexperimentId%5D/route.ts#L35) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/runs/{runId}/complete` | `POST /api/benchmark/v1/runs/[runId]/complete` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/runs/%5BrunId%5D/complete/route.ts#L27) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/benchmark/runs/{runId}/progress` | `POST /api/benchmark/v1/runs/[runId]/progress` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/runs/%5BrunId%5D/progress/route.ts#L27) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 评测 | `POST /v1/projects/{projectId}/evaluation/jobs` | 新增能力 | 契约稿 · EvaluationScheduler_submit · 202 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/jobs/{jobId}` | 新增能力 | 契约稿 · EvaluationScheduler_get · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 设备/外部 · 评测 | `PUT /v1/projects/{projectId}/evaluation/jobs/{jobId}/cancellation` | 新增能力 | 契约稿 · EvaluationScheduler_cancel · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 设备/外部 · 评测 | `GET /v1/projects/{projectId}/evaluation/jobs/{jobId}/results` | 新增能力 | 契约稿 · EvaluationScheduler_results · 200 · [已有实现](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json) |
| 设备/外部 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/upload` [契约](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) | `POST /api/skills/automation/import` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/automation/import/route.ts#L51) | 合并 · 自动化调用方打包本地目录，上传时按原流程指定 activate；请求必须带项目访问凭据 |
| 设备/外部 · 优化 | `POST /v1/projects/{projectId}/optimization/skills/{name}/activate` [契约](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json) | `POST /api/skills/automation/push` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/skills/automation/push/route.ts#L21) | 合并 · 执行激活时声明 sync=true，核对外部验证结果并登记同步 |
| 设备/外部 · 平台基础服务 | `GET /v1/platform/execution-targets` | `GET /api/benchmark/v1/execution-targets` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/benchmark/v1/execution-targets/route.ts#L42) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json) |
| 设备/外部 · 平台基础服务 | 设备命令 WebSocket（`fault.execute`） | `POST /api/fault-injection/worker/claim` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/worker/claim/route.ts#L27) | 登记设备通过长连接接收完整任务 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `GET /api/fault-injection/worker/commands` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/worker/commands/route.ts#L26) | 通过 CANCEL 下发停止命令 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `POST /api/fault-injection/worker/heartbeat` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/fault-injection/worker/heartbeat/route.ts#L27) | 通过设备注册及连接刷新运行状态 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/document-parsing` | `POST /api/ingest/parse-document` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/parse-document/route.ts#L23) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/foundation/common/document-parsing.openapi.json) |
| 设备/外部 · 平台基础服务 | — | `POST /api/ingest/proxy/[taskId]/end` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/proxy/%5BtaskId%5D/end/route.ts#L193) | 已下线，设备通过 OTLP 上报 Trace |
| 设备/外部 · 平台基础服务 | — | `POST /api/ingest/proxy/[taskId]/start` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/proxy/%5BtaskId%5D/start/route.ts#L22) | 已下线，设备通过 OTLP 上报 Trace |
| 设备/外部 · 平台基础服务 | — | `POST /api/ingest/proxy/[taskId]/[...path]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/proxy/%5BtaskId%5D/%5B...path%5D/route.ts#L51) | 已下线，设备通过 OTLP 上报 Trace |
| 设备/外部 · 平台基础服务 | `GET /v1/projects/{projectId}/platform/ras-config` | `GET /api/ingest/ras-config` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/ras-config/route.ts#L29) | 可选的集中配置；验证本机明确设置的项优先，设备日常启停从本机 CLI 操作 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json) |
| 设备/外部 · 平台基础服务 | `GET /v1/platform/installers/{installerKey}` | `GET /api/ingest/setup` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/route.ts#L2616) installerKey=standard<br>`GET /api/ingest/setup/auto` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/auto/route.ts#L69) installerKey=auto<br>`GET /api/ingest/setup/codex` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/codex/route.ts#L39) installerKey=codex<br>`GET /api/ingest/setup/deepseek-harness` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/deepseek-harness/route.ts#L39) installerKey=deepseek-harness<br>`GET /api/ingest/setup/mcts-xgovernor` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/mcts-xgovernor/route.ts#L32) installerKey=mcts-xgovernor<br>`GET /api/ingest/setup/pi-agent` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/pi-agent/route.ts#L39) installerKey=pi-agent<br>`GET /api/ingest/setup/ras-client` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/ras-client/route.ts#L39) installerKey=ras-client | 契约稿 · GetInstaller · 200；生成安装脚本，参数因安装器和平台而异 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json) |
| 设备/外部 · 平台基础服务 | `GET /v1/platform/install-assets/{assetKey}` | `GET /api/ingest/setup/bundle` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/bundle/route.ts#L89) assetKey=bundle<br>`GET /api/ingest/setup/claude` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/claude/route.ts#L22) assetKey=claude<br>`GET /api/ingest/setup/claude-context-uploader` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/claude-context-uploader/route.ts#L22) assetKey=claude-context-uploader<br>`GET /api/ingest/setup/codex/assets/[asset]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/codex/assets/%5Basset%5D/route.ts#L85) assetKey=codex.assets; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/deepseek-harness/assets/[asset]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/deepseek-harness/assets/%5Basset%5D/route.ts#L21) assetKey=deepseek-harness.assets; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/example-messages` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/example-messages/route.ts#L25) assetKey=example-messages<br>`GET /api/ingest/setup/hermes-plugin` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/hermes-plugin/route.ts#L22) assetKey=hermes-plugin<br>`GET /api/ingest/setup/jiuwen-extension` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/jiuwen-extension/route.ts#L26) assetKey=jiuwen-extension<br>`GET /api/ingest/setup/llamaindex-collector` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/llamaindex-collector/route.ts#L23) assetKey=llamaindex-collector<br>`GET /api/ingest/setup/llamaindex-collector/[archive]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/llamaindex-collector/route.ts#L23) assetKey=llamaindex-collector; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/mcts-xgovernor/assets/[asset]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/mcts-xgovernor/assets/%5Basset%5D/route.ts#L21) assetKey=mcts-xgovernor.assets; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/openclaw-watcher` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/openclaw-watcher/route.ts#L21) assetKey=openclaw-watcher<br>`GET /api/ingest/setup/opencode` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/opencode/route.ts#L30) assetKey=opencode<br>`GET /api/ingest/setup/opencode-commands/si-optimizer` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/opencode-commands/si-optimizer/route.ts#L21) assetKey=opencode-commands.si-optimizer<br>`GET /api/ingest/setup/opencode-offline-fix` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/opencode-offline-fix/route.ts#L24) assetKey=opencode-offline-fix<br>`GET /api/ingest/setup/opencode-tui` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/opencode-tui/route.ts#L21) assetKey=opencode-tui<br>`GET /api/ingest/setup/opencode-uploader` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/opencode-uploader/route.ts#L21) assetKey=opencode-uploader<br>`GET /api/ingest/setup/pi-agent/assets/[asset]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/pi-agent/assets/%5Basset%5D/route.ts#L38) assetKey=pi-agent.assets; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/qoder-desktop-vsix` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/qoder-desktop-vsix/route.ts#L21) assetKey=qoder-desktop-vsix<br>`GET /api/ingest/setup/qoder-jetbrains-plugin` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/qoder-jetbrains-plugin/route.ts#L21) assetKey=qoder-jetbrains-plugin<br>`GET /api/ingest/setup/qwencode-collector/[file]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/qwencode-collector/%5Bfile%5D/route.ts#L29) assetKey=qwencode-collector; file 取原路径变量，file 取原路径变量<br>`GET /api/ingest/setup/qwenpaw-collector` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/qwenpaw-collector/route.ts#L23) assetKey=qwenpaw-collector<br>`GET /api/ingest/setup/trae` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/trae/route.ts#L22) assetKey=trae<br>`GET /api/ingest/setup/workbuddy-collector/[file]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/ingest/setup/workbuddy-collector/%5Bfile%5D/route.ts#L32) assetKey=workbuddy-collector; file 取原路径变量，file 取原路径变量 | 契约稿 · GetInstallAsset · 200；登记资源及版本，可附文件选择，逐变体验 MIME 和授权 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json) |
| 设备/外部 · 平台基础服务 | — | `POST /api/proxy/v1/chat/completions` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/proxy/v1/chat/completions/route.ts#L25) | 旧能力已停用 · 旧接口仅返回 410。该停用入口不再登记，设备通过 OTLP 上报 Trace |
| 设备/外部 · 平台基础服务 | WebSocket | `PUT /api/reliability/client/v1/capabilities` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/capabilities/route.ts#L26) | 通过 device.capabilities 上报能力清单 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | `GET /v1/projects/{projectId}/clients/{clientId}/commands` | `GET /api/reliability/client/v1/commands/next` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/commands/next/route.ts#L29) | 升级同一路径的 WebSocket，由平台推送完整命令 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `POST /api/reliability/client/v1/commands/[commandId]/status` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/commands/%5BcommandId%5D/status/route.ts#L26)<br>`POST /api/reliability/client/v1/control-receipt` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/control-receipt/route.ts#L29) | 设备持久保存命令后发送 ACK · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `POST /api/reliability/client/v1/commands/[commandId]/status` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/commands/%5BcommandId%5D/status/route.ts#L26)<br>`POST /api/reliability/client/v1/control-receipt` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/control-receipt/route.ts#L29) | 按命令协议回传 PROGRESS 或 RESULT · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/reliability/clients/config-loads` | `POST /api/reliability/client/v1/config-loads` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/config-loads/route.ts#L26) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 设备/外部 · 平台基础服务 | `GET /v1/projects/{projectId}/platform/reliability/clients/config-snapshots/{configRef}` | `GET /api/reliability/client/v1/config-snapshots/[configRef]` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/config-snapshots/%5BconfigRef%5D/route.ts#L29) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `POST /api/reliability/client/v1/control-auth` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/control-auth/route.ts#L29) | 设备连接时校验注册凭据与设备归属 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | WebSocket | `POST /api/reliability/client/v1/control-presence` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/control-presence/route.ts#L27) | 设备在线状态由心跳维护 · [设备执行契约](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) |
| 设备/外部 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/reliability/clients/heartbeat` | `POST /api/reliability/client/v1/heartbeat` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/heartbeat/route.ts#L26) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 设备/外部 · 平台基础服务 | `POST /v1/projects/{projectId}/platform/reliability/clients/register` | `POST /api/reliability/client/v1/register` [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/reliability/client/v1/register/route.ts#L39) | 使用新版地址验证鉴权、请求及返回结果 · [已有实现](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) |
| 平台 · 诊断 | — | `DELETE /api/debug/history` 未静态定位 · [handler](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/debug/history/route.ts#L83) | 旧入口固定返回 501，建议省略；按 ID 删除保留。 |

**切换条件。** 多个旧接口合为一个时，逐一用原调用方的请求验证新接口。一个旧接口拆成多个时，逐一验证原来的每种操作。设备侧验证收件确认、执行进度、最终结果和断线后的重新发送；安装交付比对参数、文件、MIME 和编码。切换时同步更新采集器 endpoint、OAuth 回调地址和其他调用方配置。
