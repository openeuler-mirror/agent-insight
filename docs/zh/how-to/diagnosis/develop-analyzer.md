# 开发诊断分析器

[文档中心](../../../README.md) · [English](../../../en/how-to/diagnosis/develop-analyzer.md)

需要更改诊断提示或参考材料时，先查看[诊断 Skill 清单](../../../../extensions/diagnosis/skills/registry.json)。需要新的证据、执行阶段或报告结构时，再扩展分析器。以已有的产物诊断为例。

## 注册与装配

[分析器清单](../../../../extensions/diagnosis/analyzers/registry.json)中 `diagnosis` 是默认项，以下条目注册产物分析器。

```json
{"key":"artifact-diagnosis","entry":"artifact-diagnosis/index.ts","factory":"createArtifactDiagnosisPlugin"}
```

- [服务启动代码](../../../../apps/server/src/bootstrap/diagnosis.ts)从清单同级目录加载一级子目录中的 `index.ts`，调用命名工厂。key 必须唯一，默认项最多一个。工厂产生的 `descriptor.ref.key` 必须与清单一致。
- [插件契约](../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service.ts)要求协议版本 1、实现版本、64 位小写十六进制摘要、中英文标题、所需证据、参数对象约束、模型依赖和报告类型、版本、渲染器。检查[注册校验](../../../../extensions/diagnosis/analyzers/registry.ts)。同一 key 不能靠版本不同重复注册。
- 使用平台提供的运行时。声明依赖模型后，服务根据本次 `modelKey` 选择已装配的运行时。Skill 资源跟随模块发布，按 [Skill 加载器](../../../../extensions/diagnosis/skills/index.ts)核对对应目录中的 `SKILL.md` 与引用文件。

## 实现一次可追溯的分析

1. 在 `analyze(context, input, host)` 内用 `host.readEvidence` 读取本次授权的证据。记录可用和缺失材料。只有声明支持复用扫描结果时才处理宿主提供的 `savedScan`。
2. 用 `host.publish` 发布阶段 `stage`、活动 `activity` 和产物 `artifact`。阶段 ID 保持稳定，分别记录运行、完成、跳过和失败。产物区分过程可见 `progress` 与最终可见 `final`。
3. 返回摘要、发现和报告。可用章节有 Markdown、表格、指标和证据引用。选择已有渲染器时核对报告结构。新增渲染器还需同步 Web 展示。
4. [产物诊断实现](../../../../extensions/diagnosis/analyzers/artifact-diagnosis/index.ts)要求每个发现有 1 到 4 处引用，`artifactId` 须来自当前证据包，`quote` 必须能在原文精确找到。用不存在的文件 ID 或模型改写过的引文验证拒绝路径，错误为 `DIAGNOSIS_ARTIFACT_REPORT_INVALID`。这些限制属于该分析器。

## 验证

```sh
node --import tsx --test test/UT/extensions/diagnosis/*.test.ts test/UT/apps/server/diagnosis/trace-diagnosis-registry.test.ts test/UT/core/diagnosis/diagnosis-protocol.test.ts
```

再从[诊断分析](diagnosis.md)打开有权限的来源，比较运行中进度、最终报告与刷新后的历史记录。分别检查缺证据、模型失败、停止和重试，确保不同运行的阶段和引用不会串用。
