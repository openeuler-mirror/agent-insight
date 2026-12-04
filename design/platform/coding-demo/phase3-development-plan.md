# 端到端 Coding 示例开发计划

## 交付边界

按 [AGENTS.md](../../../AGENTS.md) 第 4 节，本需求涉及 Prisma schema 与新增 API 路由，必须先完成阶段 0 的设计对齐再动代码。阶段 1 起按顺序交付；每个阶段可独立验收，只有阶段 5 完成后才算端到端跑通。

| 阶段 | 内容 | 依赖 | 主要验收 |
|-|-|-|-|
| 0 | 设计对齐 | — | 维护者确认 phase2 第 17 节取舍与待确认项 |
| 1 | 示例工程、验收脚本、两版 Skill 资产 | 0 | `npm test` 修复前失败、修复后通过；v1/v2 内容可评审 |
| 2 | 数据模型、demo service、状态机与 API | 0 | 单测覆盖状态机、归属、幂等；旧库升级无数据丢失 |
| 3 | `RUN_DEMO_STEP`、客户端执行器、命令行回退 | 2 | 假 OpenCode 下 baseline/round1/round2 可跑；重复命令幂等 |
| 4 | `/demo/coding` 向导与 `/quickstart` 入口 | 2 | 9 步状态、确认/重跑/跳过、多客户端选择 |
| 5 | 诊断、v2 发布、三方对比集成 | 3、4 | 真实链路跑通一次，对比数据与 Run 一致 |
| 6 | 示例标签、统计排除、重置与精确清理 | 2 | 开关生效；删除只影响本 session |
| 7 | E2E、文档、浏览器验收 | 1–6 | 新增 E2E 用例通过；文档导航与截图齐备 |

## 阶段 0：设计对齐

1. 评审 [phase2 设计](phase2-requirements-design.md) 的 5 个结论与第 17 节取舍。
2. 重点确认：
   - demo Skill 用固定制品接口，不扩展 `SkillDeployment`；
   - 第 6 步是否允许 demo 内自动调用诊断模型；
   - 示例资产放 `examples/coding-demo/` 并随客户端包发布的体积影响；
   - 「排除示例数据」的页面范围（Dashboard、Task Insight，是否含 Version Analysis）。
3. 对齐后冻结数据模型字段与 API 路径，后续阶段不再改契约。

## 阶段 1：示例资产

### 1.1 工程与契约

1. 新建 `examples/coding-demo/`：`package.json`、`README.md`、`src/{money,inventory,orders,stats,pagination,store}.js`、`test/support/harness.js`。
2. README 写明金额按分、库存非负、业务时区、分页稳定、同类代码检查五条契约。
3. 固定 Node `>=22`、无三方依赖；`package.json` 的 `files` 增加该目录，确保进入发布包。

### 1.2 四个 bug 与验收脚本

1. 按设计实现 B1–B4，每个 bug 至少跨两个模块：
   - B1 并发预留（`inventory.js` + `orders.js`）；
   - B2 浮点折扣（`money.js` + `orders.js`）；
   - B3 UTC 日界（`stats.js` + `store.js` 的时区字段）；
   - B4 分页偏移（`pagination.js` + `orders.js`）。
2. `test/acceptance.test.js` 输出断言 ID 与业务症状，并写 `test/acceptance.result.json`（schemaVersion 1）。
3. 保证修复前 4 条失败断言稳定复现、修复后全绿；连续运行 20 次无随机失败。
4. `harnessError` 与验收失败分开：断言失败 `passed=false`；模块加载/语法错误 `harnessError=true`。

### 1.3 两版 Skill

1. `examples/coding-demo/skills/patchCopilot/v1/SKILL.md`：按 phase2 3.2 的五个缺陷编写，指令真实可执行。
2. `examples/coding-demo/skills/patchCopilot/v2/SKILL.md`：按 3.3 的七步方法论编写，包含必须执行的命令与证据要求。
3. 提供一份人工修复后的参考实现放在 `fixtures/reference/`，仅用于验证验收脚本能全绿，不参与运行。

**验收**：本机执行 `node --test`，修复前 4 个症状、修复后 0 个；`patchCopilot` 两版内容由维护者评审通过。

## 阶段 2：数据模型与 demo service

### 2.1 Prisma

1. 在 `prisma/schema.prisma` 增加 `DemoSession`、`DemoRun`，字段与索引按 phase2 第 5 节。
2. 迁移 024 允许在 Storage Core 中保存示例会话和运行记录。用上一版事务库副本执行带备份的升级，核对旧记录、外键、索引和重复执行。
3. 不新增 `Execution` 字段；demo 关联完全靠 `DemoRun.taskId`。

### 2.2 服务与状态机

1. `src/lib/demo/coding/state-machine.ts`：步骤定义、事件、状态迁移、失效规则、CAS 更新；纯函数，先写单测。
2. `src/lib/demo/coding/service.ts`：session 创建/读取/重置、Run 归档、客户端选择、skill 确保存在。
3. `src/lib/demo/coding/readiness.ts`：接入状态、模型可用、在线客户端与 demo 能力检查，返回逐项原因。
4. `src/lib/demo/coding/comparison.ts`：三方对比聚合与「无效消耗」计算。
5. `src/lib/demo/coding/suggestions.ts`：从 `DiagnosisRun.reportJson` 提取建议。
6. `src/lib/demo/coding/cleanup.ts`：按 session 精确删除与级联，逐项计数。
7. `src/lib/demo/coding/skill-asset.ts`：确保 patchCopilot v1、读取版本文件、sha256；复用 `db.createSkill/createSkillVersion/updateSkill` 原语，避免复制落盘逻辑。

### 2.3 API

1. 按 phase2 第 12 节新增 `src/app/api/demo/coding/**` 路由；统一 `user` 校验与错误码。
2. `POST .../steps/:step/run` 只做编排：校验顺序 → 生成 Run → 创建命令或返回回退信息。
3. 所有写操作幂等：重复 confirm/retry 按当前状态返回或 409，不产生重复 Run。

**验收**：专项单测覆盖状态迁移矩阵、跨用户 404、越级 409、重复回执幂等、重置保留 Run、删除范围精确。

## 阶段 3：命令与客户端执行器

### 3.1 命令总线

1. `src/lib/reliability/command-bus.ts`：加入 `RUN_DEMO_STEP`、payload schema 校验、禁止字段递归检查。
2. `src/lib/reliability/command-receipt.ts`：新增回执分支，校验 session/run 归属，写 `DemoRun`，推进状态机。
3. 客户端 `scripts/reliability-client.cjs`：`WHITELIST` 加入 action，`capabilities.actions` 声明，分发到 demo 执行器。

### 3.2 执行器

1. 新增 `scripts/demo-executor.cjs`（或同层模块）：工作区模板、快照、验收解析、Skill 制品拉取、结果格式。
2. 复用现有 OpenCode 探测/调用/事件/上传能力，不复制一套启动逻辑；固定 prompt 与超时。
3. 复用执行槽与取消机制；`CLIENT_BUSY`、`DEMO_RUN_IN_PROGRESS` 明确返回。
4. 本地 `state.json` 管理 run 幂等与崩溃恢复。
5. `bin/cli.js` 增加 `demo` 子命令，读取本机客户端配置，执行同一执行器。

### 3.3 兼容与回退

1. 旧客户端未声明 action：服务端返回 `DEMO_CLIENT_UNSUPPORTED`，页面展示命令。
2. 命令 `DELIVERY_FAILED` / `EXPIRED`：页面提供重新下发，不自动重复。
3. 客户端版本与 demo 资产版本不匹配：拒绝执行并提示升级，不静默降级。

**验收**：用假 OpenCode 可执行文件与固定资产跑通 baseline/round1/round2；重复命令只执行一次；无客户端时命令回退路径可完成一轮。

## 阶段 4：向导与入口

1. `src/app/(main)/demo/coding/page.tsx` + 组件：步骤条、单步面板、客户端选择、结果区、对比卡占位。
2. 入口：`src/app/(main)/quickstart/page.tsx` 顶部增加示例横幅卡，不改 stage 数量。
3. 统一轮询与错误展示；步骤默认停在「已完成待确认」。
4. 失败文案区分 baseline（预期问题）与 round（Agent 未修好）。
5. 中英文案与设计令牌复用，不新增局部色板。

**验收**：浏览器走查 9 步状态、刷新恢复、多 tab 冲突、重跑与跳过；未在真实 OpenCode 下运行时明确标注。

## 阶段 5：诊断、优化与对比

1. 抽取不依赖 SSE 的诊断服务端入口，demo 第 6 步调用；已有报告则复用。
2. 第 7 步建议提取与「应用建议」到工作台草稿；发布后读取真实 `activeVersion`。
3. 第 9 步对比读取 Run/Execution/DiagnosisRun；缺失显示原因。
4. 第 5 步跳转 Trace 详情，使用现有路由与 taskId 参数。

**验收**：真实链路完整跑一次，记录每步耗时、Trace 数、诊断结果、对比数据；与页面展示逐项核对。

## 阶段 6：标签与生命周期

1. 修复运行解析出 executionId 后，写入固定业务标签「示例数据」并绑定 root Trace。
2. Dashboard 四个 fleet 端点与 Task Insight 增加按 `DemoRun.taskId` 的排除条件；`breakdowns` 在 root 归并前按 taskId 剔除整棵树。
3. 页面增加「包含示例数据」开关，默认关闭（即默认排除），只影响当前筛选，不写用户偏好。
4. 重置与可选删除按 phase2 第 11 节实现；删除前列数量、删后逐项计数。

**验收**：同一环境同时存在 demo 与真实 Trace，开关两种状态的统计均正确；删除只影响本 session。

## 阶段 7：E2E 与文档

1. `scripts/demo-e2e.cjs` 跑通复现、两轮修复、验收、快照与幂等；`scripts/demo-e2e-opencode.cjs` 通过 OpenCode 替身跑真实客户端链路（runExperimentCase + 事件通道）。
2. `examples/coding-demo/scripts/verify-example.cjs` 验证示例缺陷版失败、参考修复版全绿。
3. 记录端到端报告：每步耗时、Trace 数（root/subagent）、诊断发现、三方对比。
4. 更新四类文档与导航；更新 `docs/zh/reference/reliability/client-control-api.md` 的 action 白名单。
5. 浏览器验收附截图与 console 检查结果；未验证项明确列出。

**验收**：issue 验收标准逐条映射通过，E2E 报告可复核。

## 端到端验收脚本

### 脚本入口

- 新增 `test/e2e/cases/006-coding-demo/`，沿用现有 Playwright + shared 组织；默认 `mock` 模式不调用模型，`real` 模式需要 key file。
- 单元级另加 `scripts/demo-verify.cjs`，只依赖 Node，用于本地快速验证示例资产与执行器，不启动浏览器。

### real 模式步骤

1. 准备：隔离应用、登录、注册模型、安装/启动客户端，确认 demo 能力。
2. 进入 `/quickstart` → 点击「端到端示例」→ 完成接入与模型检测。
3. 运行 baseline：断言 4 个症状、0 条 Trace。
4. 运行 round1：等待命令终态；断言 1 条 root Trace、验收未通过、可打开 Trace 详情。
5. 诊断：等待报告完成；断言 `DiagnosisRun` 生成、建议非空或明确为空。
6. 发布 v2：断言 `SkillVersion` 增加、`activeVersion` 更新。
7. 运行 round2：断言 1 条新 root Trace、验收通过或无新增回归。
8. 对比：断言三列数据与数据库记录一致；无效消耗公式正确。
9. 重置：断言 Run 保留、Trace 保留；勾选删除后断言只删本 session 关联。

### 记录字段

```json
{
  "case": "006-coding-demo",
  "mode": "real",
  "steps": [
    { "step": "baseline", "durationMs": 0, "traceCount": 0, "symptoms": 4 },
    { "step": "round1", "durationMs": 0, "rootTraceCount": 1, "subagentCount": 0, "acceptance": "failed" },
    { "step": "diagnose", "durationMs": 0, "findings": 0 },
    { "step": "round2", "durationMs": 0, "rootTraceCount": 1, "acceptance": "passed" }
  ],
  "comparison": { "baseline": "4 症状", "v1": "实际", "v2": "实际" }
}
```

- 报告区分「断言通过」与「Agent 行为符合预期」：Agent 可能一次修好，脚本记录实际值，不把预期差异判为失败。
- mock 模式使用固定的 OpenCode 假执行器，验证页面与状态机；不验证模型能力。

## 工作量与拆分建议

| 阶段 | 估时（人日） | 可独立评审的提交 |
|-|-|-|
| 0 设计对齐 | 1 | 本设计文档 |
| 1 示例资产 | 2–3 | `feat(demo): 增加 Coding 示例工程与两版 patchCopilot Skill` |
| 2 模型与服务 | 3–4 | `feat(demo): 增加 DemoSession/DemoRun 与向导状态机 API` |
| 3 命令与执行器 | 4–5 | `feat(demo): 新增 RUN_DEMO_STEP 与客户端执行器` |
| 4 向导 UI | 3–4 | `feat(demo): 增加 /demo/coding 向导与快速开始入口` |
| 5 诊断与对比 | 3–4 | `feat(demo): 接入诊断、Skill v2 与三方对比` |
| 6 标签与生命周期 | 2 | `feat(demo): 示例数据隔离、重置与清理` |
| 7 E2E 与文档 | 3 | `test(demo): 增加端到端用例并同步文档` |

建议按「模型与 API → 执行器 → UI → 集成」顺序提交，避免 UI 依赖未定的契约。

## 风险与回滚

| 风险 | 触发 | 回滚/降级 |
|-|-|-|
| 客户端执行器质量导致卡住 | 命令长期 RUNNING | 用户可跳过或重置；命令 TTL 到期转失败；不影响平台其它功能 |
| demo 资产进入发布包导致体积增大 | 打包检查 | 资产不含依赖，预计 < 200 KB；超标则改为平台制品下发 |
| 诊断成本高于预期 | 多次重跑诊断 | 同一输入复用报告；页面提示成本；不自动重试 |
| 统计过滤改动影响既有口径 | 排除条件写错 | 开关默认开启但仅对 demo taskId 生效；先在测试库对比开关前后总量 |
| 删除逻辑误删 | 级联范围错误 | 默认不删；删除前列清单；单测覆盖「只删本 session」 |
| 旧库升级失败 | 新表与索引 | 新表无可空回填；用旧库副本验证；失败不启动 |
| 真实 Agent 不稳定 | 首轮即修好或始终失败 | 允许重跑；对比记录实际值；E2E 不把行为差异判为基础设施失败 |

## 验收标准映射

| issue 验收项 | 交付阶段 | 验证方式 |
|-|-|-|
| `/quickstart` → `/demo/coding` 完成环境检测 | 4 | 浏览器 + E2E |
| 第 3 步复现 4 个业务问题 | 1、4 | 验收脚本 + 页面断言 |
| 第 4 步 1 条 root Trace 且被识别 | 3、5 | DB 计数 + 页面 |
| 第 4 步失败可查看 Trace | 4、5 | 浏览器 |
| 第 6 步诊断报告与建议 | 5 | DiagnosisRun + 页面 |
| 第 7 步编辑保存 v2 并记录版本 | 5 | SkillVersion / activeVersion |
| 第 8 步 1 条 root Trace、验收通过 | 3、5 | E2E real |
| 第 9 步三方对比一致 | 5 | 对比接口与 DB 核对 |
| 每步完成即停、支持重跑跳过 | 2、4 | 状态机单测 + 浏览器 |
| Run 按版本归档、对比取最新、历史不丢 | 2 | 单测 + 页面 |
| 重置保留 Trace；删除只删本 session | 6 | 单测 + DB 核对 |
| 示例标签与排除开关 | 6 | fleet 端点开关对比 |
| 多客户端选择/单客户端自动选中 | 4 | 浏览器 + 单测 |
| 不支持时回退命令可完成全流程 | 3、4 | 命令行跑通 |
| 回执 taskId 关联、不串数据 | 2、3 | 幂等与归属单测 |
| 子 Agent 不计数、验收不产生 Trace | 3、5 | DB 计数 |
| 端到端记录每步耗时/数据 | 7 | E2E 报告 |

## 本期明确不做

- 多场景示例框架、非 Coding 示例。
- 服务端执行用户代码或安装依赖。
- 通用远程执行、任意命令下发。
- 自动创建版本标签或改写 `/version-analysis` 聚合口径。
- 恢复任何内置演示数据注入。
