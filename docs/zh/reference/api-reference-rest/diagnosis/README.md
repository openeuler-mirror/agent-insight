# 诊断 API

内容整理自 `apps/server/rest-interfaces/diagnosis/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

诊断 API 对 Agent 的一次执行运行分析器，产出带证据引用的诊断报告。无论证据来自直接提交、实验用例还是 Agent 调试报告，都使用同一套任务模型：受理时冻结证据和分析器版本，后台执行，通过任务详情读取阶段进度、制品和最终报告。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。诊断 API 的模块约定如下：

- **基础路径**：`/v1/projects/{projectId}/diagnosis/...`。
- **联调开关**：设置 `DIAGNOSIS_WORKSPACE_MOCK=1` 时，创建诊断任务、读取诊断任务和诊断对话返回示例数据，契约中以 `x-mock-scope` 标注。

## 资源

| 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- |
| [诊断任务](runs.md) | `runs` | 创建、查询、续接、停止和删除诊断任务，读取任务制品 | [DiagnosisRun](runs.md#diagnosisrun诊断任务对象)、[DiagnosisRunProtocol](runs.md#diagnosisrunprotocol运行协议对象) |
| [诊断候选执行](executions.md) | `executions` | 按条件列出可作为诊断输入的执行 | — |
| [用例诊断](case-diagnosis.md) | `experiments/{experimentId}/cases/{caseId}/diagnoses` | 预览并确认对某次评分的诊断 | [Run](case-diagnosis.md#run用例诊断任务对象)、[Preview](case-diagnosis.md#preview诊断预览对象)、[Result](case-diagnosis.md#result评分摘要对象) |
| [Agent 调试诊断](trace-diagnosis.md) | `executions/{executionId}/trace-diagnosis` | 对执行做 Agent 调试诊断，读取或删除诊断报告 | [DebugResult](trace-diagnosis.md#debugresultagent-调试结果对象) |
| [Skills 步骤核验](skills-analysis.md) | `executions/{executionId}/trace-diagnosis/skills-analysis` | 核对执行的步骤是否符合 Skill 约定的流程 | [SkillsResult](skills-analysis.md#skillsresultskills-核验结果对象) |
| [流程对齐](analyze-match.md) | `executions/{executionId}/analyze-match` | 比较 Skill 记录的流程与实际执行的吻合程度 | [AnalysisMatch](analyze-match.md#analysismatch流程对齐结果对象) |
| [诊断对话](streams.md) | `streams` | 以 SSE 对一次执行持续问答 | [DiagnosisQuestion](streams.md#diagnosisquestion诊断提问对象)、[DiagnosisDelta](streams.md#diagnosisdelta增量回复事件)、[DiagnosisDone](streams.md#diagnosisdone结束事件) |
| [调试执行](execute.md) | `execute` | 提交一次调试执行并读取它的状态 | [DebugJob](execute.md#debugjob调试执行任务对象) |
| [调试记录](history.md) | `history` | 保存、列出和删除调试记录 | [DebugHistoryEntry](history.md#debughistoryentry调试记录对象) |
| [Skill 评测诊断](skill-library-analysis.md) | `skill-library/{name}/analysis-diagnosis` | 按 Skill 评测结果生成诊断 | [SkillDiagnosis](skill-library-analysis.md#skilldiagnosisskill-诊断对象) |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `POST` | `runs` | [创建诊断任务](runs.md#创建诊断任务) | [诊断任务](runs.md) |
| `GET` | `runs` | [列出诊断任务](runs.md#列出诊断任务) | [诊断任务](runs.md) |
| `DELETE` | `runs` | [批量删除诊断任务](runs.md#批量删除诊断任务) | [诊断任务](runs.md) |
| `GET` | `runs/{diagnosisId}` | [检索诊断任务](runs.md#检索诊断任务) | [诊断任务](runs.md) |
| `POST` | `runs/{diagnosisId}/resume` | [继续根因诊断](runs.md#继续根因诊断) | [诊断任务](runs.md) |
| `POST` | `runs/{diagnosisId}/stop` | [停止诊断任务](runs.md#停止诊断任务) | [诊断任务](runs.md) |
| `GET` | `runs/{diagnosisId}/artifacts/{artifactKey}` | [读取任务制品](runs.md#读取任务制品) | [诊断任务](runs.md) |
| `POST` | `runs/from-trace` | [从 Agent 调试报告创建诊断记录](runs.md#从-agent-调试报告创建诊断记录) | [诊断任务](runs.md) |
| `GET` | `executions` | [列出诊断候选执行](executions.md#列出诊断候选执行) | [诊断候选执行](executions.md) |
| `GET` | `experiments/{experimentId}/cases/{caseId}/diagnoses` | [列出用例诊断](case-diagnosis.md#列出用例诊断) | [用例诊断](case-diagnosis.md) |
| `POST` | `experiments/{experimentId}/cases/{caseId}/diagnoses` | [预览或发起用例诊断](case-diagnosis.md#预览或发起用例诊断) | [用例诊断](case-diagnosis.md) |
| `GET` | `executions/{executionId}/trace-diagnosis` | [读取 Agent 调试诊断](trace-diagnosis.md#读取-agent-调试诊断) | [Agent 调试诊断](trace-diagnosis.md) |
| `POST` | `executions/{executionId}/trace-diagnosis` | [发起或重跑 Agent 调试诊断](trace-diagnosis.md#发起或重跑-agent-调试诊断) | [Agent 调试诊断](trace-diagnosis.md) |
| `DELETE` | `executions/{executionId}/trace-diagnosis` | [删除 Agent 调试报告](trace-diagnosis.md#删除-agent-调试报告) | [Agent 调试诊断](trace-diagnosis.md) |
| `GET` | `executions/{executionId}/trace-diagnosis/skills-analysis` | [读取 Skills 步骤核验](skills-analysis.md#读取-skills-步骤核验) | [Skills 步骤核验](skills-analysis.md) |
| `POST` | `executions/{executionId}/trace-diagnosis/skills-analysis` | [发起或重跑 Skills 步骤核验](skills-analysis.md#发起或重跑-skills-步骤核验) | [Skills 步骤核验](skills-analysis.md) |
| `GET` | `executions/{executionId}/analyze-match` | [读取流程对齐结果](analyze-match.md#读取流程对齐结果) | [流程对齐](analyze-match.md) |
| `POST` | `executions/{executionId}/analyze-match` | [执行流程对齐](analyze-match.md#执行流程对齐) | [流程对齐](analyze-match.md) |
| `POST` | `streams` | [发起诊断对话](streams.md#发起诊断对话) | [诊断对话](streams.md) |
| `POST` | `execute` | [提交调试执行](execute.md#提交调试执行) | [调试执行](execute.md) |
| `GET` | `execute/{jobId}` | [读取调试执行](execute.md#读取调试执行) | [调试执行](execute.md) |
| `GET` | `history` | [列出调试记录](history.md#列出调试记录) | [调试记录](history.md) |
| `POST` | `history` | [保存调试记录](history.md#保存调试记录) | [调试记录](history.md) |
| `DELETE` | `history/{id}` | [删除调试记录](history.md#删除调试记录) | [调试记录](history.md) |
| `POST` | `skill-library/{name}/analysis-diagnosis` | [按 Skill 评测结果生成诊断](skill-library-analysis.md#按-skill-评测结果生成诊断) | [Skill 评测诊断](skill-library-analysis.md) |

## 参考

- [诊断 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [错误码总表](error-codes.md)：92 个错误码
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
