# skill-optimization-service

定义 Skill 库和 Skill 优化流程的契约，以及它们共用的数据类型。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [CandidateRetest](interfaces/CandidateRetest.md) | 候选行为复测的结果。 |
| [DiagnosisFindingSelection](interfaces/DiagnosisFindingSelection.md) | 优化所使用的诊断发现。 |
| [DiagnosisOptimizationFinding](interfaces/DiagnosisOptimizationFinding.md) | 优化所处理的诊断发现之一。 |
| [DiagnosisOptimizationRun](interfaces/DiagnosisOptimizationRun.md) | 把诊断转化为 Skill 候选的后台运行。 |
| [DiagnosisOptimizationSource](interfaces/DiagnosisOptimizationSource.md) | 优化所依据的诊断。 |
| [EnterpriseSkillSync](interfaces/EnterpriseSkillSync.md) | 一次企业 Skill 同步的结果。 |
| [ExperimentOptimization](interfaces/ExperimentOptimization.md) | 候选在多轮验证中的优化过程。 |
| [OptimizationPlan](interfaces/OptimizationPlan.md) | 优化所提议改动的计划。 |
| [OptimizationSession](interfaces/OptimizationSession.md) | 一个优化会话及其消息、迭代草稿和诊断。 |
| [OptimizationSessionSummary](interfaces/OptimizationSessionSummary.md) | 优化会话列表中的一项。 |
| [PlanItem](interfaces/PlanItem.md) | 优化计划中的一项计划改动。 |
| [SkillCandidate](interfaces/SkillCandidate.md) | 对 Skill 的一项提议改动，发布前需要经过验证。 |
| [SkillCatalogQuery](interfaces/SkillCatalogQuery.md) | Skill 库的筛选和分页。 |
| [SkillCatalogService](interfaces/SkillCatalogService.md) | 管理 Skill 库中的 Skill 及其版本。 |
| [SkillDraft](interfaces/SkillDraft.md) | Skill 草稿的文件集。 |
| [SkillDraftVerification](interfaces/SkillDraftVerification.md) | Skill 草稿静态检查的结果。 |
| [SkillIteration](interfaces/SkillIteration.md) | 优化运行产生的一份草稿。 |
| [SkillOptimizationService](interfaces/SkillOptimizationService.md) | 以候选的形式提出对 Skill 的改动，验证它们，并发布通过验证的候选。 |
| [SkillPublication](interfaces/SkillPublication.md) | 发布候选的结果。 |
| [SkillReference](interfaces/SkillReference.md) | 标识 Skill 的一个已存储版本。 |
| [SkillSummary](interfaces/SkillSummary.md) | Skill 库中的一个 Skill 及其全部版本。 |
| [SkillVersionFiles](interfaces/SkillVersionFiles.md) | Skill 的一个版本，带有主文件，并按需带有全部文件。 |
| [SkillVersionReceipt](interfaces/SkillVersionReceipt.md) | 存储 Skill 版本的调用的回执。 |
| [SkillVersionSummary](interfaces/SkillVersionSummary.md) | Skill 的一个已存储版本。 |
| [SkillWorkflowDefinition](interfaces/SkillWorkflowDefinition.md) | 从 Skill 内容解析出的工作流。 |
| [SourceFinding](interfaces/SourceFinding.md) | 已有的工作流中仍可能包含诊断引用成为必填之前保存的发现。 |
| [TeamOptimizationPlan](interfaces/TeamOptimizationPlan.md) | 从团队运行的诊断发起的 Skill 优化计划。 |
| [TraceVerificationTarget](interfaces/TraceVerificationTarget.md) | 重新执行某个来源实验的测试用例的设备。 |
| [VerificationRound](interfaces/VerificationRound.md) | 一轮优化的得分和草稿。 |
| [VerificationScore](interfaces/VerificationScore.md) | 一次验证在一组测试用例上的得分。 |
| [VerificationSettings](interfaces/VerificationSettings.md) | 候选针对其来源实验进行验证的设置。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [DiagnosisOptimizationEvent](type-aliases/DiagnosisOptimizationEvent.md) | 优化运行中的一个事件。 |
| [ExternalSkillVerification](type-aliases/ExternalSkillVerification.md) | Skill 版本的外部验证状态。 |
| [ExternalVerificationResult](type-aliases/ExternalVerificationResult.md) | Skill 版本外部验证的结果。 |
| [PlanItemUpdate](type-aliases/PlanItemUpdate.md) | 可以应用到计划项上的改动。 |
| [SkillFiles](type-aliases/SkillFiles.md) | 按相对路径索引的 Skill 文件；值为 UTF-8 文本。 |
| [SkillFlow](type-aliases/SkillFlow.md) | Skill 版本已存储的工作流。 |
| [SkillFlowAnalyzer](type-aliases/SkillFlowAnalyzer.md) | 从 Skill 的内容解析出工作流。 |
| [SkillOptimizationWorkspace](type-aliases/SkillOptimizationWorkspace.md) | 同一个 Skill 工作区的目录服务与优化服务。 |
| [SkillRetestPlan](type-aliases/SkillRetestPlan.md) | 候选复测的计划。 |
| [SourcePointRef](type-aliases/SourcePointRef.md) | 指向诊断中的某一个发现。 |
