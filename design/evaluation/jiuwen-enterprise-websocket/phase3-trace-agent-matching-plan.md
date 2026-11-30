# JiuwenSwarm 企业接入 Trace 名称映射开发计划

关联 [Issue #464](https://gitcode.com/openeuler/agent-insight/issues/464)，归属 E1 Evaluation；基于已有[企业账号接入设计](./phase2-design.md)补充已有 Trace 评测的名称适配。

## 1. 目标与范围

用户在新建普通单组实验中选中企业授权 Agent 后，可以查询、圈选其已上报的 JiuwenSwarm Trace；历史数量、追加 Case 和监听使用相同的 Agent 匹配规则。生成 Trace 继续使用原企业执行 ID 下发。

本次仅修改 Insight 仓库的客户端能力上报、服务端查询及必要错误展示。保留现有下拉框、步骤、搜索、时间、标签和分页交互，不修改 Jiuwen 代码、Prisma schema、采集入库逻辑或历史 Trace，不新增 API 路由、数据库迁移、凭据配置或实验快照字段。

LLM 对比的自动配对走独立查询链路，本轮不承诺修复；Skill 隔离、FI、Benchmark、实例级 Trace 身份及历史改名回填均不纳入。

## 2. 开发前置核验

实施前选取一个企业授权 Agent，对照以下三个值，记录脱敏证据：

1. Manager `/api/v1/user-console/agent-contexts` 中，与选定 `bot_id`、用户、群组和实例对应的 `agent_name`。
2. Insight 下拉框实际提交的 `jiuwen-ee-…`，以及同一目录项的显示标签。
3. 当前用户下一条已入库主 Trace 的 `Execution.agentName` 和 `framework`。

本计划将接口的 `agent_name` 称为“授权目录名称”，不预先认定它取自 Agent 配置模板或 Agent 模板。名称的上游业务归属与“能否用它匹配 Trace”分别核验；相关背景见 [Gateway 名称透传 PR](https://atomgit.com/openJiuwen/agent-gateway/pull/454/discuss)。

只有授权目录名称与 Trace 落库名称按现有采集规范一致时，才实施下述直接映射。若不一致，先明确现有接口中哪个字段与 Trace 同源；不得通过拆分 `label`、模糊搜索、默认 `main_agent` 或输入相似度推断对应关系。取证不记录密码、Token、Cookie 或内部服务地址。

本次实现依据已核对的 Manager 字段读取链路、Gateway 名称透传契约及用户确认的上游上报方式；隔离 fixture 覆盖 `gen_ai.agent.name` 聚合入库到企业 ID 查询的链路。尚未读取实际企业部署的授权目录与 Trace 样本，部署验收时仍须完成上述三值对照。

## 3. 名称契约

| 字段 | 示例 | 用途 |
| --- | --- | --- |
| `agentCatalog[].id` | `jiuwen-ee-<hash>` | 下拉框实际选中值、执行调度和实验 Agent 标识，保持不变 |
| `agentCatalog[].label` | `test1 · 实例 · 群组` | 展示与已有显示名称快照，保持不变 |
| `agentCatalog[].traceAgentName` | `test1` | 新增可选能力元数据，保存经前置核验可匹配 Trace 的授权目录名称 |
| `Execution.agentName` | `test1` | 已有落库名称，读取时匹配，不改写 |

`traceAgentName` 通过现有能力 JSON 持久化，既不是新数据库列，也不是客户端可更改执行目的地的参数。它不参与企业 ID 哈希计算、WebSocket 路由、模型选择或执行授权。

名称校验与 Jiuwen 名称透传契约对齐：字符串、去除首尾空白后非空、不含控制字符、最多 128 个 Unicode 码点。非法值按缺失处理，不能截断成另一个合法名称。查询侧处理当前采集端已有的名称规范，包括 `default` 哨兵映射为 `jiuwenswarm`；不借此重命名其他 Agent。

## 4. 文件改动清单

| 文件 | 计划改动 |
| --- | --- |
| [scripts/jiuwen-enterprise-ws.cjs](../../../scripts/jiuwen-enterprise-ws.cjs) | 构造目录项时显式上报 `traceAgentName`；原 `id`、`label`、模型与就绪语义不变 |
| [src/lib/reliability/client-registry.ts](../../../src/lib/reliability/client-registry.ts) | 扩展能力类型与规范化白名单；缺字段兼容旧客户端，非法名称不截断、不保留额外字段 |
| [src/lib/engine/experiment/execution-targets.ts](../../../src/lib/engine/experiment/execution-targets.ts) | 透传可选名称，增加共用的服务端 Trace 名称解析；与在线执行目标探测分开 |
| [src/app/api/experiments/agents/route.ts](../../../src/app/api/experiments/agents/route.ts) | 企业候选项按映射名称和框架取得历史 Trace 数量，保留稳定 ID 与独立执行目标 |
| [src/app/api/experiments/traces/route.ts](../../../src/app/api/experiments/traces/route.ts) | 查询前解析企业 ID，叠加名称、框架及现有筛选条件，返回明确的映射错误 |
| [src/lib/engine/experiment/experiment-watch.ts](../../../src/lib/engine/experiment/experiment-watch.ts) | 监听复用相同解析及框架约束，保留生命周期、开启时间、用户归属和去重规则 |
| [src/lib/evaluation-assets/append-experiment-cases.ts](../../../src/lib/evaluation-assets/append-experiment-cases.ts) | 手动或监听追加固定数据集版本的 Case 时，按映射名称和冻结平台校验实际 Trace |
| [src/components/eval/ExperimentWizard.tsx](../../../src/components/eval/ExperimentWizard.tsx) | 小范围补充请求失败判断与错误展示；跨页全选遇到错误停止，不提交部分新增选择 |
| [src/components/eval/AddExperimentCasesDialog.tsx](../../../src/components/eval/AddExperimentCasesDialog.tsx) | 复用已有错误区展示查询错误，不再把失败吞成正常的 0 条记录 |

向导和追加弹窗展示服务端返回的映射错误，下拉框继续提交企业执行 ID。

## 5. 实施顺序

### P0：确认名称与边界

完成第 2 节的字段核验；确认本轮按“同一 Insight 用户、JiuwenSwarm 框架、落库名称”筛选。不同实例或群组的同名 Agent 若只上报名称，会共享候选 Trace；企业执行 ID 仍保持独立。若要求实例级隔离，应另行设计可验证的来源字段，本计划不能以名称推断替代。

开始源码修改前，读取本机 `node_modules/next/dist/docs/` 中相关 Route Handler 与客户端组件指南。

### P1：补齐能力元数据

在企业目录构造及服务端规范化中加入可选的 `traceAgentName`，沿用注册和能力刷新链路。检查 [reliability-client.cjs](../../../scripts/reliability-client.cjs) 当前整体透传 `agentCatalog` 的行为；无需为新字段新增传输通道。

用现有本地 HTTP/WebSocket fixture 验证名称原样传递，包含中文及名称中自带 ` · ` 分隔符的情况；保留不同 `bot_id` 的不同执行 ID。缺少或非法名称不使原有任务执行能力失效。

### P2：提供统一解析

在服务端模块中增加共用解析，建议返回以下三种结果：

- 普通 Agent：使用原名称与原查询行为，不新增框架条件。
- 企业 Agent 映射成功：返回查询名称和固定框架 `jiuwenswarm`。
- 企业 Agent 映射失败：返回明确的缺失或冲突错误，禁止退化为无 Agent 条件的查询。

解析仅查看当前 Insight 用户、未解绑客户端已保存的能力目录。它不能调用 Manager 登录接口，也不能复用仅列在线、模型就绪目标的逻辑；客户端离线或模型暂不可用时，已有 Trace 仍应可评测。

相同企业 ID 在多个客户端上报相同有效名称时去重；有效名称不一致时判定冲突，不按主机顺序、在线状态或最新心跳猜选。若仅有旧客户端且缺少名称，返回缺失错误；不存在当前用户上下文时不跨用户寻找映射。

### P3：统一数量与列表

`agents` 接口保留以企业 ID 区分的候选项，按 `(framework, traceAgentName)` 查取现有 root Trace 统计；同一候选拥有多个客户端时不得重复累加同一批 Trace。不同企业 ID 即使名称相同，也不能合并选项或覆盖执行目标。

`traces` 接口使用解析结果构造 `agentName` 和框架约束，再与现有用户归属、root、搜索、时间、标签、模型和分页条件取交集。列表数量与记录查询复用同一个条件；不能放宽到跨框架同名记录。

历史数量仍统计全部历史，第二步继续应用当前时间范围等筛选；二者的匹配身份一致，不要求筛选后的数量始终相等。保留目前候选项的显示与过滤策略，本次不通过恢复全部历史别名绕过映射。

建议映射缺失或冲突返回 HTTP `409`，保留字符串 `error`，增加稳定 `code`，例如 `JIUWEN_TRACE_AGENT_NAME_MISSING`、`JIUWEN_TRACE_AGENT_NAME_CONFLICT`。其他请求失败沿用现有错误处理。候选统计无法解析时不猜填数量，并提供可供现有诊断或列表错误区使用的原因。

### P4：接通监听及错误展示

监听查询采用与列表相同的名称和框架；`Experiment.agentName` 仍保存原执行标识，不用显示标签替换。解析失败时跳过本轮，不创建 Case、不推进分页游标，并输出可定位的脱敏诊断；能力刷新后下一轮重试。一次扫描内复用同一用户/企业 ID 的解析结果，避免每个实验重复读取目录。

映射发生变化时清理该实验的扫描游标，从头按现有去重规则扫描。已创建 Case、已有评估结果和人工评分保持原有行为。

向导及追加 Case 请求检查非成功响应，展示接口给出的更新客户端或重新确认映射提示；正常空结果继续使用原空列表文案。新请求成功或筛选变化后清除过期错误，沿用已有请求序号保护，避免旧响应覆盖新选择。跨页全选失败时保留此前已选项，但不提交本轮只拉取了一部分的数据。

追加弹窗通过同一 `traces` API 列出候选。固定数据集版本的实验在写入 Case 前复用名称解析器，再核对实际 Trace 的平台、名称和输入。只冻结数据集且尚无 Case 时，企业目录映射可确定 JiuwenSwarm 平台。写入时缺少映射或映射冲突会返回带错误码的 `409`，监听保留当前 Trace 供下一轮重试。已绑定 Case 的详情和结果继续读取已保存的数据。

### P5：回归与文档

优先扩展已有行为测试，避免只断言实现字符串：

| 测试文件 | 验证重点 |
| --- | --- |
| [jiuwen-enterprise-ws.test.ts](../../../test/jiuwen-enterprise-ws.test.ts) | 名称透传、中文、含分隔符、非法值；执行 ID 与目标 bot 不变 |
| [jiuwen-enterprise-catalog.test.ts](../../../test/jiuwen-enterprise-catalog.test.ts) | 新字段白名单、旧目录兼容、同 ID 去重与冲突、离线目录及用户隔离 |
| [experiment-agent-identity.test.ts](../../../test/experiment-agent-identity.test.ts) | 企业 ID 与落库名不同也能列出 Trace；数量不重复，同名候选的执行目标保持独立 |
| [experiment-trace-filters.test.ts](../../../test/experiment-trace-filters.test.ts) | 搜索、时间、标签和普通 Agent 条件继续成立 |
| [experiment-watch.test.ts](../../../test/experiment-watch.test.ts) | 企业 ID 映射、框架限制、完成状态、开始时间、晚到 Trace、去重与失败后恢复 |
| [experiment-versioned-append.test.ts](../../../test/experiment-versioned-append.test.ts) | 固定版本的手动追加、空实验监听、映射错误恢复、冻结平台和 Case 来源校验 |
| [experiment-agent-ownership.test.ts](../../../test/experiment-agent-ownership.test.ts) | 用户与系统 Agent 归属约束不被名称适配放宽 |
| [jiuwen-experiment-runtime.test.ts](../../../test/jiuwen-experiment-runtime.test.ts) | 继续以稳定 ID 精确选择企业目标，原生成 Trace 链路无回归 |

接口集成 fixture 至少放入：当前用户同名 Jiuwen Trace、另一框架同名 Trace、另一用户同名 Trace、子 Agent、超出时间范围记录；只有满足全部条件的目标 root Trace 返回。另验证缺失/冲突错误能到达两个现有界面错误区，类型检查不能替代这项验证。

实施后先跑受影响测试，再按仓库要求执行 `npm run test`；全量失败需区分既有基线和本次回归。源码类型检查及受影响文件 lint 作为辅助检查，不修改 scripts、CI 或依赖。

同步现有[实验操作指南](../../../docs/zh/how-to/evaluation/experiments.md)、[实验 API 参考](../../../docs/zh/reference/evaluation/experiments-api.md)、[执行环境参考](../../../docs/zh/reference/evaluation/execution-environment.md)及相应英文页，说明字段语义、客户端更新、同名聚合和错误码；按现有导航约定同步教程、操作指南入口，不在开发者导航中写逐次改动摘要。

浏览器验证须先取得用户确认，再使用 `bash scripts/develop_start.sh`。Golden path：选企业 Agent → 已有 Trace 圈选 → 创建并查看 Case → 追加 Case；边界至少覆盖旧客户端缺字段或目录冲突，监听另验证完成 Trace 入选。未执行时明确记录“未在浏览器中验证”，不能将本计划或隔离 API 测试当成部署环境验收。

## 6. 部署与完成条件

先部署支持可选字段的 Insight 服务端，再更新对应的 Insight 常驻客户端并等待能力刷新；仅部署网页不能让旧客户端补出已经丢弃的授权目录名称。沿用现有安装、托管和配置，不修改 Jiuwen 服务与采集扩展；常驻客户端若与 AgentServer 共用生命周期，按现有部署入口重启所需进程。

回滚沿用旧服务端或旧客户端版本，无数据结构和历史记录转换。旧版本对新元数据可忽略；回滚后该名称匹配问题可能恢复，应明确告知。

交付应同时满足：

1. 前置核验能证明授权目录名称与当前 Trace 落库名称一致，术语不混用。
2. 对企业 ID 发起已有 Trace 查询，正确返回当前用户、对应框架及名称的 root 记录。
3. 数量统计、追加 Case 与监听使用相同名称规则，保留原有筛选与去重。
4. 旧目录、冲突、离线、用户隔离和同名多目标均有行为验证；失败不表现为正常空结果。
5. 原稳定 ID、WebSocket 授权及生成 Trace 路径不变；无 schema、路由或历史数据修改。
6. 相关测试与指南已同步；真实联调及浏览器验证范围如实记录。
