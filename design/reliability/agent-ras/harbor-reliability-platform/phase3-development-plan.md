# Harbor 可靠性实验（平台侧）· 开发计划

> 设计见 [phase2](phase2-requirements-design.md)。每一步都可以独立提交和验证；后一步依赖前一步。

## 步骤

| # | 内容 | 主要文件 | 验证 |
|---|------|----------|------|
| 1 | 客户端补充：默认小类、置信度要求、`reliability-catalog`、`--extra-instruction`；`summarize` 增加 `confidence/tools/complete/agentSeconds`；`receive` 输出证据，没有证据时拒收 | `services/harbor/reliability/__init__.py`、`reliability/evidence.py`、`benchmark.py` | `tests/test_harbor_reliability.py` 补充：目录摘要稳定，任一项变化后摘要随之变化；作答命令带置信度要求；`summarize` 的各个字段；`receive` 的输出和拒收；用真实 OpenCode 的测试核对置信度的提取 |
| 2 | 数据模型：`ExperimentCase.reliabilityCondition/reliabilityRepeat`、`BenchmarkCaseRun.reliabilityEvidenceJson` 与索引 | `prisma/schema.prisma` | `scripts/db_push.sh` 在旧库上自动补齐，不触发数据丢失拦截 |
| 3 | 协议类型：`BenchmarkRunConfig.reliability`、冻结配置、`SlotRecord`、`ReliabilitySummary` | `packages/benchmark-protocol/src/contracts.ts` | 新增 `test/benchmark-reliability-contracts.test.ts`：冻结配置的解析与类型守卫 |
| 4 | 目录接口与缓存 | `src/lib/benchmark/reliability-catalog.ts`、`src/app/api/benchmark/reliability/catalog/route.ts` | 接口测试：返回大类和默认小类；客户端命令失败时给出明确错误 |
| 5 | 创建：校验、按大类展开、冻结、按槽位生成用例和 Run、上限配置 `benchmarks.reliability.maxSlots` | `src/lib/benchmark/experiment-service.ts`、`src/app/api/experiments/route.ts`、`config/benchmark/platform.yaml` | 新增 `test/benchmark-reliability-experiment.test.ts`：5 题两个大类生成 30 个槽位，排序正确；只选一类时生成 5 × 4 = 20 个；各项校验的错误码；不开可靠性时与现状一致 |
| 6 | 派题：`--reliability` 参数、`agentConfig.reliability`、客户端 `reliability` 能力检查（含 `catalogVersion`） | `src/lib/benchmark/orchestrator.ts`、`services/executor/src/environment/datasets/harbor.cjs`、`packages/benchmark-protocol/environment.cjs` | 扩展 `test/benchmark-execution-dispatch.test.ts`：派题参数正确、摘要包含条件、不支持的客户端进入 `blocked` |
| 7 | 接收：写入 `reliabilityEvidenceJson`，登记 `kind=reliability` 证据文件 | `src/lib/benchmark/evaluation-scheduler.ts` | 扩展 `test/benchmark-result-processing-api.test.ts`：证据落库、无证据时为 null、证据文件可读 |
| 8 | 指标：全部指标与诊断 | `src/lib/benchmark/reliability-metrics.ts` | 新增 `test/benchmark-reliability-metrics.test.ts`，覆盖 phase2 第 8 节列出的情况；期望值由 lab Python 实现对同一组 fixture 生成，并随 fixture 一起提交 |
| 9 | 结果接口：`reliability` 区块，用例行的可靠性字段，`condition` 和 `class` 筛选 | `src/lib/benchmark/experiment-result-service.ts`、`src/app/api/benchmark/v1/experiments/[experimentId]/route.ts` | 接口测试：旧实验返回 `reliability: null`；非法筛选值返回 400；列出全部槽位 |
| 10 | 向导：第一步新增"可靠性评测"类型和扰动大类区块（默认全选，至少选一个）；"配置作答"步骤限制 Agent；摘要显示运行总数 | `src/components/eval/ExperimentWizard.tsx` | 扩展 `test/benchmark-experiment-wizard-ui.test.ts`：非 Harbor 数据集时禁用；不能取消最后一个大类；提交请求中带 `classes`；非 OpenCode Agent 置灰 |
| 11 | 结果页：可靠性区块、按条件明细、运行列表的新列和筛选、用例详情的证据卡片 | `src/components/eval/ExperimentDetail.tsx`、`ExperimentCaseDetail.tsx` | 组件测试；征得同意后启动 dev server，走一遍创建、运行、查看的主路径，以及非 Harbor 数据集的边界情况 |
| 12 | 文档 | phase2 第 13 节所列 | 按 AGENTS.md 第 4 节的口径自查 |

## 端到端验收

用本地 Docker 和本机 OpenCode 2.2.0，配合脚本化模型（最终回复中附带置信度），从平台创建一个 2 题、两个大类都选的可靠性评测，共 2 × 6 = 12 个运行。核对：

- 结果页列出 12 行，每行的条件和证据都正确；
- 全部指标与离线计算结果一致；
- 重试一个扰动运行后，条件不变，指标随之更新。

结果记录在 [需求清单](../../../README.md) 对应行的状态列。

## 风险

| 风险 | 应对 |
|------|------|
| 每道题的运行数变成 6 倍，排队变长 | 创建时显示运行总数，并设上限；沿用现有的执行并发和评测并发配置 |
| 追加置信度要求改变了题面 | 所有槽位追加同一段文字，正常和扰动之间仍然可比；结果页的配置摘要中说明；与非可靠性实验的正确率不直接比较 |
| 默认小类对某些题集不适用（例如工具没有文本输出时不会命中） | 不计入的运行按"没有实际命中"单独统计，结果页可以看到；后续开放小类选择 |
| 扰动目录升级后，新旧实验口径不同 | 创建时冻结 `catalogVersion` 和展开后的小类；跨实验对比留到后续，并要求 `catalogVersion` 相同 |
| `hooks.jsonl` 过大导致提交超限 | 另立需求，在 bridge 侧限制单个事件的文本长度 |
| OpenCode 升级后插件接口变化 | 客户端运行后的插件检查会直接判为失败；`tests/test_harbor_reliability.py` 的真实 OpenCode 测试按版本复跑 |
