# trace-service

定义观测模块的 Trace 接入、证据、标签和 Span 契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AcceptedOtlpTraces](interfaces/AcceptedOtlpTraces.md) | 含有 Span 的 OTLP Trace 导出的受理结果。 |
| [InteractionSummary](interfaces/InteractionSummary.md) | 交互列表中显示的单个 Span 名称。 |
| [NormalizedTraceIntake](interfaces/NormalizedTraceIntake.md) | 受理框架适配器已经标准化的 Span。 |
| [ObservationAdapter](interfaces/ObservationAdapter.md) | 把一个原始批次转换为标准化的 Span。 |
| [ObservationAdapterInput](interfaces/ObservationAdapterInput.md) | 宿主读取已授权的原始批次，将输入流交给扩展。 |
| [ObservationProcessor](interfaces/ObservationProcessor.md) | 在声明的阶段转换标准化 Span。 |
| [ObservationService](interfaces/ObservationService.md) | 受理 Trace 批次并读取已索引的 Trace。 |
| [ObservationSpan](interfaces/ObservationSpan.md) | 标准化后的单个 Span。时间是以字符串表示的 Unix 纳秒，避免数值精度损失。 |
| [ObservationTraceDetail](interfaces/ObservationTraceDetail.md) | 包含全部可见 Span 的 Trace 详情。 |
| [ObservationTraceSpanPage](interfaces/ObservationTraceSpanPage.md) | Trace 的一页 Span。 |
| [ObservationTraceSummary](interfaces/ObservationTraceSummary.md) | 观测浏览器列表中的 Trace 摘要。 |
| [OtlpIntakeMetadata](interfaces/OtlpIntakeMetadata.md) | 在 HTTP 入口得到、随批次一起存储的观测信息。 |
| [OtlpTraceIntake](interfaces/OtlpTraceIntake.md) | 受理 OTLP Trace 导出，不拒绝空导出。 |
| [OtlpWireFormat](interfaces/OtlpWireFormat.md) | OTLP 导出请求的传输格式属性。 |
| [TaggedTraceExecution](interfaces/TaggedTraceExecution.md) | Trace 的执行归档条目及其绑定的标签。 |
| [TraceBatch](interfaces/TraceBatch.md) | 原始 Trace 批次及存储其字节的制品。 |
| [TraceBatchReceipt](interfaces/TraceBatchReceipt.md) | 跟踪一个已受理批次索引过程的回执。 |
| [TraceDetail](interfaces/TraceDetail.md) | 一次性返回的 Trace 完整内容。 |
| [TraceEvidence](interfaces/TraceEvidence.md) | 已冻结为制品的 Trace 版本。 |
| [TraceEvidenceService](interfaces/TraceEvidenceService.md) | 把 Trace 版本冻结为不可变的证据，供后续分析使用。 |
| [TraceSpanPageQuery](interfaces/TraceSpanPageQuery.md) | 从 Trace 中读取的 Span 窗口。 |
| [TraceSummary](interfaces/TraceSummary.md) | 不含 Span 的 Trace 摘要。 |
| [TraceTag](interfaces/TraceTag.md) | 为调用方存储的标签。 |
| [TraceTagDraft](interfaces/TraceTagDraft.md) | 由调用方提供的标签字段。 |
| [TraceTagService](interfaces/TraceTagService.md) | 管理标签及其在执行上的绑定。 |
| [TraceTransferService](interfaces/TraceTransferService.md) | 文件导入与采集器上报分别受理。输入为导出文件的原始 JSON 字节。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [ExecutionTag](type-aliases/ExecutionTag.md) | 附加到执行上的标签字段。 |
| [ObservationValue](type-aliases/ObservationValue.md) | Span 属性的值，与 JSON 兼容。 |
| [Receipt](type-aliases/Receipt.md) | 已受理 Trace 批次的回执。 |
| [TeamTraceView](type-aliases/TeamTraceView.md) | 只读展示。traceRevision 仍是所有操作使用的归档标识。 |
| [TraceImportResult](type-aliases/TraceImportResult.md) | 导入 Trace 包文件的结果。 |
| [TraceService](type-aliases/TraceService.md) | `ObservationService` 的别名。 |
| [TraceStatus](type-aliases/TraceStatus.md) | Trace 的生命周期状态。 |
| [TraceTagKind](type-aliases/TraceTagKind.md) | Trace 标签的用途。 |

## Variables

| Variable | Description |
| ------ | ------ |
| [jiuwenFrameworkKeys](variables/jiuwenFrameworkKeys.md) | 可能携带九问框架名称的属性键。 |
| [jiuwenFrameworks](variables/jiuwenFrameworks.md) | 用于判定 Span 属于九问 Span 的框架名称，比较时不区分大小写。 |

## Functions

| Function | Description |
| ------ | ------ |
| [belongsToJiuwenAgent](functions/belongsToJiuwenAgent.md) | 判断一次 Skill 加载是否属于某个 Agent Span。 |
| [isAgentOperation](functions/isAgentOperation.md) | 判断 Span 是否记录了 Agent 操作。 |
| [isFailedJiuwenSkillLoad](functions/isFailedJiuwenSkillLoad.md) | 判断一次 Skill 加载是否以失败结束。 |
| [isJiuwenInternalAgentSpan](functions/isJiuwenInternalAgentSpan.md) | 判断 Span 是否是九问团队运行的内部 Agent Span。 |
| [isJiuwenSkillLoader](functions/isJiuwenSkillLoader.md) | 判断 Span 是否在加载 Skill。 |
| [isJiuwenSkillTool](functions/isJiuwenSkillTool.md) | 判断 Span 是否是九问的 `skill_tool` 调用。 |
| [isJiuwenSpan](functions/isJiuwenSpan.md) | 根据传入 Span 的 `attributes` 判断它是否由九问框架上报。 |
| [matchesJiuwenSkillLoad](functions/matchesJiuwenSkillLoad.md) | 判断一次 Skill 加载是否对应给定的 Skill 版本。 |
| [traceInteractionCount](functions/traceInteractionCount.md) | 统计 Trace 中记录交互的 Span。 |
