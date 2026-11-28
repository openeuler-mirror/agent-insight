# Harbor 可靠性实验（平台侧）· 开发计划

> 设计见 [phase2](phase2-requirements-design.md)。每一步都可以独立提交和验证；后一步依赖前一步。

## 步骤

| # | 内容 | 主要文件 | 验证 |
|---|------|----------|------|
| 1 | 条件目录：`benchmark.py reliability-catalog`；`receive` 输出 `reliabilityEvidence` 与 `failedChecks`；请求带 `reliability` 却没有证据时拒收 | `services/harbor/benchmark.py`、`services/harbor/reliability/__init__.py` | `tests/test_harbor_reliability.py` 补目录摘要稳定性、receive 输出与拒收用例 |
| 2 | 数据模型：`ExperimentCase.reliabilityCondition/reliabilityRepeat`、`BenchmarkCaseRun.reliabilityEvidenceJson` 与索引 | `prisma/schema.prisma` | `scripts/db_push.sh` 在旧库上自动补齐，不触发数据丢失拦截 |
| 3 | 协议类型：`BenchmarkRunConfig.reliability`、冻结配置与 `SlotRecord` / `ReliabilitySummary` 类型 | `packages/benchmark-protocol/src/contracts.ts` | 新增 `test/benchmark-reliability-contracts.test.ts`（类型守卫与冻结配置解析） |
| 4 | 创建：校验、目录冻结、按槽位生成用例和 Run、上限配置 `benchmarks.reliability.maxSlots` | `src/lib/benchmark/experiment-service.ts`、`src/app/api/experiments/route.ts`、`config/benchmark/platform.yaml` | 新增 `test/benchmark-reliability-experiment.test.ts`：AC-1 的槽位数量与排序、各校验错误码、不开可靠性时与现状一致 |
| 5 | 派题：`--reliability` 参数、`agentConfig.reliability`、客户端 `reliability` 能力检查 | `src/lib/benchmark/orchestrator.ts`、`services/executor/src/environment/datasets/harbor.cjs`、`packages/benchmark-protocol/environment.cjs` | 扩展 `test/benchmark-execution-dispatch.test.ts`：派题参数、摘要包含条件、不支持的客户端进入 `blocked` |
| 6 | 接收：写入 `reliabilityEvidenceJson`，登记 `kind=reliability` 证据文件 | `src/lib/benchmark/evaluation-scheduler.ts` | 扩展 `test/benchmark-result-processing-api.test.ts`：证据落库、无证据时为 null、证据文件可读 |
| 7 | 指标：`reliability-metrics.ts` | `src/lib/benchmark/reliability-metrics.ts` | 新增 `test/benchmark-reliability-metrics.test.ts`，用例见 phase2 第 8 节；期望值与 lab 的 Python 实现对同一组数据的结果一致 |
| 8 | 接口：结果接口加 `reliability` 与 `condition` 筛选；新增 `GET /api/benchmark/reliability/catalog` | `src/lib/benchmark/experiment-result-service.ts`、`src/app/api/benchmark/v1/experiments/[experimentId]/route.ts`、`src/app/api/benchmark/reliability/catalog/route.ts` | 接口测试：旧实验返回 `reliability: null`，非法条件筛选返回 400 |
| 9 | 界面：向导区块、详情页可靠性区块、用例列与筛选、用例详情证据卡片 | `src/components/eval/ExperimentWizard.tsx`、`ExperimentDetail.tsx`、`ExperimentCaseDetail.tsx` | 扩展 `test/benchmark-experiment-wizard-ui.test.ts`；征得同意后启动 dev server，走一遍创建、运行、查看的主路径，以及一个不支持 Agent 的边界情况 |
| 10 | 文档 | phase2 第 12 节所列 | 按 AGENTS.md 第 4 节的口径自查 |

## 端到端验收

用本地 Docker 和本机 OpenCode 2.2.0，配合脚本化模型，从平台创建一个 2 题、`tool-timeout` 与 `text-envelope`、正常重复 2 次的实验，共 2 × (2 + 2) = 8 个运行。核对：

- 每个运行的条件和证据；
- 指标与离线计算结果一致；
- 重试一个扰动运行后，条件不变，指标随之更新。

结果记录在 [需求清单](../../../README.md) 对应行的状态列。

## 风险

| 风险 | 应对 |
|------|------|
| 槽位数量成倍增长，派题和评测排队变长 | 创建时显示运行总数，并设上限；沿用现有的执行并发和评测并发配置 |
| 扰动目录升级后，新旧实验口径不同 | 创建时冻结 `catalogVersion` 与 `classes`；跨实验对比留到后续，并要求 `catalogVersion` 相同 |
| `hooks.jsonl` 过大导致提交超限 | 在 bridge 侧限制单个事件里文本的长度（另立需求），并在提示中建议减少干预次数 |
| OpenCode 升级后插件接口变化 | 客户端运行后的插件检查会直接判为失败；`tests/test_harbor_reliability.py` 的真实 OpenCode 测试按版本复跑 |
