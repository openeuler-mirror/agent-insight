# 诊断插件协议

诊断插件扩展 E2 的分析能力，统一使用平台任务 REST 和任务生命周期。任务服务契约见 [DiagnosisTaskService](../../packages/core/diagnosis/interfaces/diagnosis-service.ts)，扩展契约见 [DiagnosisPlugin](../../packages/core/diagnosis/interfaces/diagnosis-plugin-service.ts)。

## 注册与默认选择

分析器登记在 `extensions/diagnosis/analyzers/registry.json`，每个 key 对应一个工厂。Skill 资源独立登记在 `extensions/diagnosis/skills/registry.json`，资源位于所属 key 目录。

宿主加载受信任注册表，检查 key、入口路径、工厂返回身份、协议版本和重复项。默认注册表可由 `DIAGNOSIS_ANALYZER_REGISTRY` 替换；仅有一个实现时可以自动选择；多个实现使用注册项的 `default: true` 或 `DIAGNOSIS_DEFAULT_ANALYZER_KEY` 确定默认值。默认值有歧义或未登记时拒绝启动。内置方案使用 `diagnosis` 标识，扩展方案使用独立 key。

实现修订和代码/资源摘要用于任务绑定与执行校验，用户界面不拼接版本后缀，也不提供插件选择。插件不能自行注册 HTTP 路由，不能接管项目授权、任务队列或数据库租约。

## 输入、绑定与执行

提交输入包含 executionId 或已授权的 evidence，以及插件声明的 options。E2 固定轨迹修订或核验 ArtifactRef，按 optionsSchema 校验参数，并保存实现 descriptor、摘要和模型绑定。

插件通过 `analyze(context,input,host)` 执行。host 只允许读取任务绑定的证据，按协议发布阶段、活动和制品。证据包含 kind、schema type/version 和 primary/context 用途。宿主以 DiagnosisEvidenceReader 按类型与版本显式装配，读取器负责所属模块授权与不可变修订校验；声明 requiredEvidence 本身不构成访问权限。

来源通过同一任务受理路径提交 source 关联和有版本的 contexts 快照；这两项由可信来源适配层生成，不接受公开提交任意指定。插件输入只包含通用 contexts，没有实验专属字段。预览与受理复用 checkCapability，提交时重新校验。

同一任务的输入和绑定固定。变更默认实现或默认模型只影响新任务；执行时找不到绑定实现、摘要变化、模型配置被删除或修订变化时明确失败，不静默换实现或凭据。模型绑定只保存配置身份及摘要，不保存明文密钥。

options 使用有界 JSON Schema 子集：type、properties、required、additionalProperties、items、enum、minimum、maximum、minItems、maxItems、maxLength。默认拒绝未声明参数和不支持的关键字。参数最多 64 KiB，JSON 深度最多 24。

## 阶段与报告

外层统一生命周期，插件自行定义阶段标识、数量、顺序及结果内容。阶段从 running 进入 completed、failed 或 skipped，已结束阶段不能重新使用。活动关联所属阶段，并有单调序号。

每个任务最多 100 个阶段、10,000 次进度发布；任务快照保留最近 300 条事件供页面读取，不将其作为完整审计事件库。

报告由 type/version 标识数据格式，公共 sections 支持 markdown、table、metrics、evidence；payload 保留方法特有数据。报告最多 4 MiB。外层协议不要求不同插件使用相同业务字段，Web 数据适配方式见[通用工作台](shared-workbench.md)。

## 制品与发布

制品使用稳定 key 和不可变 ArtifactRef，按 progress 或 final 标识可见性。同内容去重保存；progress 可在运行中读取，final 仅在任务 completed 且校验通过后开放。校验失败不发布最终结论。

目录类数据按需作为本次任务的可选 catalog 制品发布，显示名称从任务摘要或该制品读取。其他方法无须提供目录；报告不依赖当前全局目录或插件目录 HTTP。

## 统一任务 REST

前缀为 `/v1/projects/{projectId}/diagnosis`，精确请求、响应、鉴权和 ApiError 见[OpenAPI](../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json)。

| 方法与路径 | 语义 |
| --- | --- |
| `POST /runs` | 校验证据和参数，持久受理任务后返回 `202 {id}`。请求携带 Idempotency-Key，同键同输入返回原任务，内容变化返回冲突。 |
| `GET /runs` | 返回 `{items,nextCursor?}`，按可信项目、工作区和调用者隔离，支持 executionId 筛选和游标分页。 |
| `GET /runs/{id}` | 返回状态、绑定、持久化阶段与事件、制品引用和报告。 |
| `POST /runs/{id}/stop` | 持久请求取消；调用方继续读取任务终态。 |
| `DELETE /runs` | 提交 1～100 个 ID，去重后在同一事务中核对权限和终态并删除独立任务历史。 |
| `GET /runs/{id}/artifacts/{key}` | 在当前身份与任务绑定范围内读取已发布 JSON 制品，并检查可见性。 |

列表在数据库内完成授权范围、实现及 executionId 筛选后，再按创建时间和 ID 倒序分页。limit 默认为 100、范围 1～100。游标保留数据库时间精度并绑定筛选条件，不依赖处理上一页的服务进程，也不冻结整个集合。

实验关联任务和普通任务共用队列、worker、列表、详情、取消与报告；实验记录按来源保留，通用历史删除返回 DIAGNOSIS_SOURCE_RECORD_RETAINED。

整批删除按稳定顺序锁定并验证。任一任务不可见或不存在时返回 404，任一任务仍活动时返回 409，整批不删除。删除保留去重回执，原键重放返回 `DIAGNOSIS_RUN_DELETED`；重新诊断使用新键。原始 Trace 与不可变制品不随任务历史删除，不承诺关系事务可以回滚 ArtifactStore 写入。

## 失败、取消和恢复

失败或取消的链路诊断如果已经发布异常分析，详情页提供「从根因诊断继续」。续接使用原任务的冻结证据、来源快照和已发布的候选异常，创建一条可独立跟踪的新任务。平台在启动模型之前重新校验候选异常及其证据定位，并直接进入根因诊断。原任务和诊断结果可分别查看。

`POST /v1/projects/{projectId}/diagnosis/runs/{diagnosisId}/resume` 接收幂等键。任务必须在当前账号和工作区内可见，分析器必须支持续接。新任务记录来源诊断 ID，使用当前选定的诊断模型和运行时限。

任务、绑定、进度、取消、租约和失败上下文写入共享存储。取消通过持久状态和受控 AbortSignal 传播；终止后任务状态为 cancelled，未完成阶段展示 skipped。已失去租约的执行方不能写回进度或结果。

实例失效后由租约允许其他实例接管，以绑定输入重新执行，不恢复进程内工具对话。错误通过平台 ErrorReporter 捕获一次，任务和 REST 保留 code、error_id、request_id；日志等级与敏感信息规则见[设计总览](README.md#日志与错误定位)。

## 扩展接入要求

1. 实现公开 DiagnosisPlugin，声明独立 key、内部修订、代码/资源摘要、证据、optionsSchema 和报告身份。
2. 将实现与 Skill 分别登记到所属分类注册表，由宿主选择并注入平台依赖。
3. 优先使用公共 sections；结构化轨迹报告通过本地数据适配器接入共享工作台，不复制整套页面。
4. 验证参数、授权、固定证据、发布、取消、失效租约和绑定变化。需要真实模型的实现分别验证执行链路与结论质量。

平台不提供旧协议兼容门面、旧数据迁移或按任务 ID 前缀选择不同前端接口的机制。

## 产物证据与策略选择

默认 Trace 策略保持其轨迹证据要求。没有显式指定分析器时，任务服务优先使用能处理当前证据的默认策略；默认策略不适用且恰有一个已登记策略满足所需证据时，使用该策略。匹配存在歧义时拒绝受理；显式指定实现不会改选。所选 descriptor、实现摘要、模型及固定证据一起写入任务。执行失败或权限失败不触发改选。

Benchmark 来源适配器通过 Benchmark 的授权读取端口核对原始文件大小和 SHA-256，生成诊断拥有的不可变产物快照。快照内联任务、已选评分和文本节选，包含原文件摘要、截断标记与未读取原因；不保存可任意遍历的外部引用。快照按项目、工作区和主体绑定，使用共享 ArtifactStore，引用携带读取所需 sizeBytes。预览、受理和后台执行均检查证据。

文本产物策略登记为 `artifact-diagnosis`，Skill 位于同名 skills 目录。每份文件最多读取 2 MiB，最多选取 20 份，总文本预算 128 KiB；单份最多节选 32 Ki 字符，实际字节还受剩余预算约束。非 UTF-8 文本、二进制和超限文件明确记录为未读取。没有可读文件且没有可用 Trace 时返回 DIAGNOSIS_ARTIFACTS_UNREADABLE。

产物分析通过受限平台工具读取内容并提交报告，每条发现须有可机械核对的原文引用。通用工作台展示产物清单、引用和限制，不生成没有依据的执行时间线。缺少 Trace 或节选不完整时明确说明分析范围；无法由证据支持的原因只能作为假设或证据不足。没有可核对的 Skill 绑定时，报告可查看，Skill 优化保持不可用。
