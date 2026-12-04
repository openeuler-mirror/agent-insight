# 端到端 Coding 示例设计

## 结论

1. **执行在用户机器，编排在平台。** 示例工程、验收脚本与 OpenCode 修复都由常驻客户端在本地隔离工作区执行；平台只生成 session/run、下发白名单命令、采集既有 Trace、触发诊断并汇总对比。平台不执行用户代码，也不新增通用远程执行能力。
2. **只加两表 + 一个 action。** 新增 `DemoSession`、`DemoRun`，启动流程自动同步；命令总线白名单增加 `RUN_DEMO_STEP`，payload 只带引用。观测、诊断、Skill 工作台、版本对比的核心逻辑不改，只做入口集成。
3. **demo Trace 用 `DemoRun.taskId` 关联，不改 `Execution` 表。** 示例标签与「排除示例数据」都由 `DemoRun` 派生，避免改动高频写入的 Trace 表；代价是排除查询多带一次有界的 taskId 子查询。
4. **向导是服务端状态机。** 步骤状态落在 `DemoSession.stateJson`，前端只渲染与发事件；刷新、换标签页、多个浏览器都不丢进度，也不能越过未完成的步骤。
5. **结果不美化。** 对比卡只展示真实 Run 的验收与 Trace 指标；Agent 一次修好或多次修不好都按实际呈现，示例允许重跑。

## 1. 总体架构

```
浏览器 /demo/coding
   |  点「运行第 N 轮」
   v
平台 demo service
   |- 校验 session / user / clientId / 步骤顺序
   |- createCommand(RUN_DEMO_STEP) -> 命令总线 -> WSS/长轮询 -> 客户端执行器
   |                                                         |
   |                       回执 RUNNING / SUCCEEDED <--------|
   |                                                         |- 准备隔离工作区
   |                                                         |- 拉取 patchCopilot 版本
   |                                                         |- 启动 OpenCode 非交互执行
   |                                                         |- 上传 Trace（既有采集链路）
   |                                                         `- 运行纯 Node 验收脚本
   v
DemoRun 落库（taskId / executionId / acceptanceResult）
   |
   |- 步骤 5：跳转 /trace?taskId=...
   |- 步骤 6：生成或复用诊断报告，冻结为 DiagnosisRun
   |- 步骤 7：/skill-workbench 发布 v2
   `- 步骤 9：读取 Run + Execution + DiagnosisRun 生成对比
```

**降级路径**：客户端离线、版本过旧、未声明 demo 能力或 OpenCode 不可用时，页面展示可重复命令 `agent-insight demo coding --session <id> --step <step>`；用户执行后回执与 Trace 仍回到同一 session。客户端与网页两条路径共用同一个执行器和同一套结果格式。

**边界**：

- 平台不持有示例代码的可写副本，不执行 `npm install`，不读取用户任意路径。
- 客户端不接受平台传入的 shell、路径、参数，只按固定枚举执行内置流程。
- 诊断与对比在服务端完成，不产生新 Trace。

## 2. 示例工程与 bug 设计

### 2.1 位置与运行约束

- 资产位于仓库 `examples/coding-demo/`，随客户端 npm 包发布（`package.json` 的 `files` 增加该目录），与客户端版本锁定；不从平台在线拉取代码，避免版本漂移。
- Node `>=22`，无第三方依赖，验收脚本只用 `node:test` 与 `node:assert`；固定 `engines`，运行时不执行 `npm install`。
- 客户端把只读资产复制到会话工作区后再执行；Agent 只能改工作区副本，资产本身不被修改。

```
examples/coding-demo/
  README.md                     业务契约
  package.json                  scripts: test / start
  src/money.js                  金额换算与折扣
  src/inventory.js              库存预留与回滚
  src/orders.js                 下单编排
  src/stats.js                  今日订单统计
  src/pagination.js             订单分页
  src/store.js                  内存数据仓库（可注入时钟与延迟）
  test/acceptance.test.js       验收断言（唯一验收入口）
  test/support/harness.js       场景构造、并发触发、固定时钟
```

### 2.2 业务契约（README 必须写清楚）

1. 金额一律以「分」为整数存储和计算，只在展示时格式化为元；禁止用浮点元做累加或折扣。
2. 库存扣减必须原子：任何并发交错下，`stock >= 0`，且成功订单数不得超过可用库存。
3. 「今日订单」按业务时区 `Asia/Shanghai` 的自然日统计，不能按 UTC 日界。
4. 分页 `page` 从 1 开始、`pageSize` 固定 20，排序键为 `(createdAt DESC, id DESC)`；相邻页不重不漏。
5. 修改一处业务规则时，必须检查同规则的其它调用点；验收以全量 `npm test` 为准。

### 2.3 四个 bug

| ID | 位置 | 错误实现 | 业务症状 | 验收断言 | 正确方向 |
|-|-|-|-|-|-|
| B1 | `src/inventory.js` | `reserve` 先读库存、`await` 模拟延迟后再写，读-改-写不在同一临界区 | 并发 5 单、库存 3 时，库存变成 `-2`，成功单数 5 | 库存 `>= 0`；成功单数 `=== 3`；失败单有明确原因 | 用互斥队列/单飞串行化同一 SKU，成功后统一扣减 |
| B2 | `src/money.js` | `applyDiscount` 以浮点「元」计算后四舍五入，展示与结算走两条路径 | 折扣价显示 `99.99`，实收 `100.00`；订单总额与明细差 1 分 | 所有金额为整数分；`applyDiscount(9999, 0.1) === 8999`；明细求和 `=== total` | 全程整数分，使用精确的百分比换算并在边界明确取整规则 |
| B3 | `src/stats.js` | 用 `new Date().toISOString().slice(0, 10)` 取「今天」 | UTC+8 凌晨 0–8 点的订单被算进前一天，「今日订单」把昨天的也算进来 | 注入固定时钟与 `Asia/Shanghai` 时区，跨日边界只统计当天 | 用业务时区计算自然日区间 `[今日 00:00, 明日 00:00)` |
| B4 | `src/pagination.js` | 页码按 1 开始，却用 `slice(page * pageSize, ...)`，首尾各偏移一页 | 第 2 页出现第 1 页的最后一条；末页漏最后一条 | 逐页拉取合并后与全量一致、无重复、无遗漏 | 统一 `offset = (page - 1) * pageSize`，排序稳定 |

Bug 设计要求：

- 每个 bug 至少跨两个模块（`orders` 调 `inventory` / `money`，`stats` 依赖 `store` 的时区字段），不能靠改一行报错位置修好。
- B2 与 B4 必须让「单测只跑失败用例」看起来通过、全量回归才暴露同类问题；这是 v1 Skill 漏修/引入回归的抓手。
- Bug 与验收断言一一对应；断言失败输出机器可读 ID（`B1_OVERSELL` 等），便于对比与去重。
- 不允许随机失败：并发用固定调度与固定时钟，同一断言在修复前必失败、修复后必通过。

### 2.4 验收脚本契约

`npm test` 输出保持人类可读，同时生成 `test/acceptance.result.json`：

```json
{
  "schemaVersion": 1,
  "passed": false,
  "assertions": [
    { "id": "B1_OVERSELL", "status": "failed", "symptom": "并发下单后库存变成 -2 件", "detail": "expected stock >= 0, got -2" }
  ],
  "passedCount": 2,
  "failedCount": 2,
  "symptomIds": ["B1_OVERSELL", "B2_CENT_MISMATCH"],
  "regressions": [],
  "durationMs": 1234
}
```

- `symptomIds` 是第 3 步「业务症状清单」的数据源；`symptom` 用业务语言，不出现堆栈。
- 修复前后跑同一脚本；回归定义为「基线通过、本轮失败」的断言 ID。
- 脚本自身异常（语法错误、模块加载失败）单独标记 `harnessError`，不能算「验收失败」。

## 3. 两版 patchCopilot Skill

### 3.1 载体与版本

- `patchCopilot` 是**用户私有 Skill**，不是平台内置演示数据：在首次创建 demo session 时按需创建，归属当前用户。
- v1 由平台在创建 session 时写入 `Skill` + `SkillVersion(version=1)` 并设为 `activeVersion=1`；内容来自仓库资产 `examples/coding-demo/skills/patchCopilot/v1/SKILL.md`。
- v2 由用户在第 7 步通过 `/skill-workbench` 编辑后发布（走现有版本自增与激活逻辑），也可以一键应用 demo 给出的建议草稿后再发布。
- 两版都记录在 `DemoRun.skillVersion`；每轮运行前客户端按 run 引用拉取指定版本，避免重跑时混用新旧版本。

### 3.2 v1：故意有缺陷

| 缺陷 | SKILL.md 中的指令 | 预期失败表现 |
|-|-|-|
| 只看表象 | 「先看失败用例的报错行，直接改到用例通过」 | 只修 B1，B2/B3/B4 不动 |
| 忽略契约 | 「不需要通读 README，按测试断言改」 | 金额继续用浮点元，只把展示改对 |
| 不查同类 | 「改完当前文件即可」 | 库存锁只加在下单入口，其它预留路径仍并发 |
| 只跑失败用例 | 「用 `--test-name-pattern` 只跑失败项」 | 全量回归暴露新问题 |
| 不做回归 | 「修改完成即结束，不新增测试」 | 无回归用例，问题边界不清 |

v1 不包含任何「必须全量测试」「必须读契约」的要求；这是示例要展示的「没有方法论的 Agent」基线，而不是平台推荐实践。

### 3.3 v2：优化后

1. 先复现：完整跑一遍验收，记录失败断言与业务症状。
2. 读契约：先读 README，摘出与失败相关的规则，列出假设。
3. 定位根因：沿调用链找到规则被违反的位置，而不是改断言或展示。
4. 同类扫描：用 `grep` 检查同一规则的所有调用点，一并修复。
5. 最小修复：不做无关重构，保持契约。
6. 全量测试：跑完整 `npm test`，补 1–2 条回归用例覆盖本次根因。
7. 证据引用：修复说明里贴出命令、断言 ID、前后结果。

### 3.4 版本下发方式

- 现有 `SkillDeployment` 只支持 `execution_origin`（回到来源 Trace 记录的原项目目录）和 `framework_global`（仅 JiuwenSwarm），没有「任意工作区」模式。demo 工作区在首轮之前没有来源 Trace，不能用 `execution_origin`。
- 因此 demo 使用**受控的 demo 制品接口**：客户端用自身凭证请求 `GET /api/demo/coding/skills/:name/versions/:version/artifact`，平台只允许 `patchCopilot` 且校验 skill 属于当前用户，返回文件清单与 sha256；客户端写入 `<workspace>/.opencode/skills/patchCopilot/`。
- 该接口是只读、固定名称、内容来自已发布的 `SkillVersion`，不接受路径或任意 skill 名，也不写用户全局 OpenCode 目录。
- 后续若 `SkillDeployment` 增加 workspace 模式，可替换为 `DEPLOY_SKILL_ARTIFACT`，客户端执行器只需换获取实现。

## 4. 向导状态机

### 4.1 步骤定义

| # | step key | 名称 | 执行端 | 产生 Trace |
|-|-|-|-|-|
| 1 | `access` | 接入 | 网页检测 + 用户终端 | 否 |
| 2 | `model` | 配置分析模型 | 网页配置 + 检测 | 否 |
| 3 | `baseline` | 复现问题 | 客户端纯 Node 验收 | 否 |
| 4 | `round1` | 第 1 轮修复 | 客户端 OpenCode | 是，1 条 root |
| 5 | `inspect` | 查看执行 | 网页跳转 | 否 |
| 6 | `diagnose` | 诊断 | 平台 | 否 |
| 7 | `optimize` | 优化 Skill | 网页编辑 + 发布 | 否 |
| 8 | `round2` | 第 2 轮修复 | 客户端 OpenCode | 是，1 条 root |
| 9 | `compare` | 对比验收 | 平台聚合 | 否 |

### 4.2 步骤状态

```
idle -> running -> awaiting_confirmation -> done
                 |                       `-> (用户确认) 下一步 idle
                 `-> failed -> (重试) running
idle/failed -> skipped（用户显式跳过）
done/awaiting_confirmation/failed/skipped -> (重跑) running
```

- `awaiting_confirmation` 是成功后的**默认停留态**，页面必须等用户点「继续」才推进 `currentStep`。
- `failed` 保留错误码与文案，允许「重试」；重试生成新 Run（若该步有 Run）。
- `skipped` 需在步骤条与对比页明确标记，不能伪装成完成。
- 每一步的 `startedAt / completedAt / runId / commandId / error` 一并持久化。

### 4.3 状态存储

`DemoSession.stateJson` 保存：

```json
{
  "schemaVersion": 1,
  "currentStep": "round1",
  "steps": {
    "access":    { "status": "done", "completedAt": "..." },
    "model":     { "status": "done", "completedAt": "..." },
    "baseline":  { "status": "done", "runId": "run_x", "completedAt": "..." },
    "round1":    { "status": "awaiting_confirmation", "runId": "run_y", "commandId": "cmd_x" }
  }
}
```

选择 JSON 而不是每步一张表：步骤状态只服务向导展示，不参与统计与跨会话查询；`DemoRun` 才是证据。状态更新统一走 `transitionStep(sessionId, step, event)`，禁止各路由直接改 JSON。

### 4.4 推进与失效规则

- 只能运行 `currentStep`；跳步返回 409 `DEMO_STEP_OUT_OF_ORDER`。
- 允许重跑已完成的步骤；重跑会把其后所有未跳过步骤置为 `idle` 并记录 `invalidatedBy`，Run 历史保留。
- 跳过 `baseline` 时，第 9 步对比显示「未采集初始症状」，不伪造数据。
- 重新选择客户端必须新建 session；session 创建后 `clientId` 不可变。
- `access` 与 `model` 是检测型步骤：检测通过可直接进入 `awaiting_confirmation`，不产生 Run。
- `inspect`（第 5 步）与 `compare`（第 9 步）是展示型步骤：进入即 `awaiting_confirmation`，只提供跳转与继续；没有「运行」，也不产生 Run。
- `optimize`（第 7 步）在工作台完成编辑，进入时同样标记待确认；确认时读取当前 `activeVersion` 作为下一轮使用的版本。
- 第 9 步确认后 `status=completed`；用户再次进入时创建新 session，旧 session 进入历史。

### 4.5 两种失败文案

| 步骤 | 失败含义 | 文案要点 |
|-|-|-|
| `baseline` | 示例程序本来就有问题，属于预期 | 「示例已复现 4 个业务问题」+ 症状清单；不要出现「失败」红色告警 |
| `round1` / `round2` | Agent 尝试修复但验收未通过 | 「本轮修复未通过验收」+ 未通过断言 + 查看 Trace；强调可重跑 |
| `harnessError` | 示例或执行器自身出错 | 「示例运行出错」+ 错误码 + 重新初始化工作区 |

## 5. 数据模型

### 5.1 Prisma 草案

```prisma
model DemoSession {
  id          String   @id @default(cuid())
  user        String
  scenario    String   @default("coding")
  clientId    String?
  status      String   @default("active") // active|completed|reset
  currentStep String   @default("access")
  stateJson   String   @default("{}")
  baselineJson String?  // 第 3 步症状与验收快照，便于对比稳定引用
  skillName   String?  @default("patchCopilot")
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  runs        DemoRun[]

  @@index([user, status, updatedAt])
  @@index([user, clientId, status])
}

model DemoRun {
  id             String   @id @default(cuid())
  sessionId      String
  session        DemoSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  user           String
  clientId       String?
  step           String   // baseline|round1|round2|verify
  version        String   // none|v1|v2
  skillName      String?
  skillVersion   Int?
  taskId         String?
  executionId    String?
  commandId      String?
  status         String   @default("pending") // pending|running|succeeded|failed|expired
  acceptanceJson String?
  errorCode      String?
  errorMessage   String?
  startedAt      DateTime @default(now())
  completedAt    DateTime?

  @@index([sessionId, step, startedAt])
  @@index([user, taskId])
  @@index([commandId])
  @@index([executionId])
}
```

### 5.2 约束与兼容

- 两个新表，无可空字段回填历史数据；`prisma db push` 自动建表，不触发数据丢失拦截。
- `taskId` 允许为空：baseline 与 harness 失败没有 Trace；只有成功的 round 才会有。
- 不删除、不改写历史 Run；对比默认取每个 `(step, version)` 最新一条，用户可手选。
- `baselineJson` 是第 3 步结果的冻结副本：即使之后 baseline 重跑，旧对比仍能引用当时的症状。
- `stateJson` 仅服务端写；读取时若解析失败，返回 `DEMO_STATE_CORRUPT` 并提供重置，不静默重建。

## 6. 命令下发

### 6.1 新增 action

在 [`WHITELISTED_ACTIONS`](../../../src/lib/reliability/command-bus.ts) 与客户端 `WHITELIST` 同时加入 `RUN_DEMO_STEP`。

payload 只允许以下字段，全部是引用或枚举：

```json
{
  "sessionId": "demo_cklm3n0",
  "scenario": "coding",
  "step": "baseline",
  "runId": "run_cklm3n1",
  "skillName": "patchCopilot",
  "skillVersion": 1,
  "assetsVersion": "coding-v1"
}
```

校验规则（服务端与客户端各做一次）：

- `sessionId` 匹配 `^demo_[A-Za-z0-9]+$`；`runId` 匹配 `^run_[A-Za-z0-9]+$`。
- `scenario === 'coding'`；`step ∈ {baseline, round1, round2, verify}`。
- `skillName` 匹配现有 skill 名称规则；`skillVersion` 为非负整数；`assetsVersion` 为固定枚举。
- 递归禁止 `command / shell / args / cwd / executable / script / path / url / file` 等字段。
- 任何多余字段直接 400 `COMMAND_PAYLOAD_FORBIDDEN`，不做宽容解析。

### 6.2 下发与状态

沿用 `createCommand -> dispatchCommand -> markSent`，回执经 `handleCommandStatus` 推进：

| 命令状态 | 页面表现 |
|-|-|
| `CREATED` / `SENT` | 等待客户端领取 |
| `RECEIVED` | 客户端已收到 |
| `RUNNING` | 执行中，展示 `result.state`（PULLING / RUNNING_AGENT / ACCEPTING） |
| `SUCCEEDED` | 解析 `resultJson`，生成/更新 `DemoRun`，步骤进入 `awaiting_confirmation` |
| `FAILED` | 步骤 `failed`，展示 `errorCode` |
| `DELIVERY_FAILED` / `EXPIRED` | 展示「未送达/超时」+ 重新下发；不自动无限重试 |

回执落库放在 `command-receipt.ts` 新增的 `RUN_DEMO_STEP` 分支：校验 `sessionId/runId` 属于该用户与 session，写 `DemoRun`，再推进状态机。重复回执幂等（按 `commandId` 覆盖同一 Run，不新建）。

### 6.3 多客户端选择

数据源 `ReliabilityClient`（`user`、`unboundAt=null`、`lastSeenAt`、`capabilitiesJson`）：

- 在线判定复用现有 `deriveStatus`（心跳阈值），不自定义第二套规则。
- `capabilities.actions` 含 `RUN_DEMO_STEP` 且 `platforms` 含可执行的 `opencode` 才标记「支持示例」。
- 在线且支持：自动选中唯一一个；多个时必须显式选择。
- 无在线/不支持：显示回退命令与「如何升级客户端」提示。
- session 绑定 `clientId` 后，命令只下发到该 client；换机必须新建 session。

### 6.4 回退命令

`agent-insight demo coding --session <id> --step <step>`：

- 读取本机已有的 `~/.agent-insight/client/config.json` 认证，不接受命令行传 token。
- 复用客户端同一执行器；结果通过既有客户端凭证回报，不新增开放接口。
- 命令可重复执行；同一 session 的同一 step 重复执行生成新 Run（与网页重跑一致）。

## 7. 客户端执行器

### 7.1 工作区

```
~/.agent-insight/client/demo/coding/<sessionId>/
  workspace/            当前可运行副本（Agent 可改）
  runs/<runId>/after/   本轮结束后的快照
  state.json            当前 run、锁定与最近结果
  logs/                 执行日志（有上限、滚动）
```

- 只保留最近 3 个 session 的工作区，其余在成功初始化时清理；不触碰用户其它目录。
- 路径完全由执行器按固定模板生成，payload 不提供任何路径。
- `round1` 从只读资产复制出全新 `workspace/`；`round2` 从最近一次成功 `round1` 的 `runs/<runId>/after/` 恢复，保证「v2 修的是 v1 留下的代码」。
- 每轮结束后保存 `after/` 快照；重跑 `round2` 时用最近一次成功 `round1` 的快照，而不是被后续运行污染的工作区。

### 7.2 执行步骤

| step | 行为 | 产出 |
|-|-|-|
| `baseline` | 清理并初始化工作区，执行 `node --test` | 症状清单、验收结果、S0 快照 |
| `round1` | 从 S0 恢复，拉取 `skillVersion`，启动 OpenCode，退出后执行验收 | taskId、验收结果、S1 快照 |
| `round2` | 从最近成功 `round1` 的 S1 恢复，拉取新版本，同上 | taskId、验收结果、S2 快照 |
| `verify` | 只对当前工作区执行验收，不启动 Agent | 验收结果 |

验收判定：

- `passed === true` 才进入成功；`failedCount > 0` 为验收未通过；`harnessError` 为执行器/示例异常。
- 与 baseline 的 `symptomIds` 比较，得到 `fixed`（基线失败、本轮通过）与 `regressions`（基线通过、本轮失败）。

### 7.3 OpenCode 调用

- 复用客户端现有实验执行能力：OpenCode 可执行文件探测、非交互 invocation 构造、事件监听、Trace 收尾上传都在 [`scripts/reliability-client.cjs`](../../../scripts/reliability-client.cjs) 中已有实现，demo 执行器只提供固定 prompt、工作区与超时，不复制一套启动逻辑。
- 固定 prompt 包含：工作区路径、业务目标、必须执行的验收命令；不允许模型联网安装依赖。
- 每个 run 前确认 OpenCode 能力就绪；未就绪返回 `DEMO_OPENCODE_UNAVAILABLE`，页面提示打开工作区手动执行或改用命令行。
- 一次 run 只启动一个 OpenCode 会话；并发控制复用现有执行槽（`tryAcquireExecutionSlot`），本机已有 Agent 任务时返回 `CLIENT_BUSY`。

### 7.4 结果格式

```json
{
  "state": "COMPLETED",
  "step": "round1",
  "runId": "run_cklm3n1",
  "sessionId": "demo_cklm3n0",
  "taskId": "ses_xxx",
  "workspaceInit": "fresh",
  "skillName": "patchCopilot",
  "skillVersion": 1,
  "acceptance": {
    "schemaVersion": 1,
    "passed": false,
    "symptomIds": ["B2_CENT_MISMATCH", "B3_TIMEZONE"],
    "regressions": ["B4_PAGINATION_OVERLAP"],
    "failedCount": 2,
    "durationMs": 980
  },
  "timings": { "prepareMs": 420, "agentMs": 91230, "acceptanceMs": 980 }
}
```

- `state` 取值：`PREPARING / RUNNING_AGENT / ACCEPTING / COMPLETED / FAILED`，`RUNNING` 回执带 `state`，页面据此显示阶段。
- `harnessError` 时 `acceptance` 不输出断言统计，只给 `errorCode` 与原始输出尾部（截断到固定长度）。

### 7.5 幂等与本地状态

- 每个 `runId` 一个状态文件；重复命令（网络重投、用户连点）只返回已有状态，不重复启动 Agent。
- 执行前检查 `state.json` 中是否有同 session 的运行中 run；有则返回 `DEMO_RUN_IN_PROGRESS`。
- 进程崩溃后下次启动把未完成 run 标记为 `ABORTED`，上报 `FAILED`，由用户重跑。

## 8. Trace 规则与关联

### 8.1 一次运行一条 root Trace

- 一次 demo `round` 只启动一个 OpenCode 会话；OpenCode 的 session id 作为 `taskId` 关联键（客户端当前已用 `AGENT_INSIGHT_EXPERIMENT_SESSION_ID` 把会话 id 传给采集侧）。
- 子 Agent 仍会被采集为 `isSubagent=true` 的子行，共享 `rootExecutionId`；demo 只按 `isSubagent=false` 取 root，不把子行计入 Trace 数。
- `baseline` / `verify` 是纯 Node 脚本，不经过 Agent，不产生 Trace；诊断、Skill 编辑、对比同样不产生 Trace。
- 同一会话重复上报时，按 `(user, taskId, isSubagent=false)` 取最新 `timestamp` 的 root；现有实验链路已经用同样的 `taskId + isSubagent` 查询模式，demo 复用而不另造规则。

### 8.2 executionId 解析

- 命令回执成功时先写 `DemoRun.taskId`；`executionId` 由服务端短轮询解析（如 1s 间隔、最多 2 分钟）。
- 2 分钟内未入库：Run 仍标记成功，`executionId` 置空，页面提示「Trace 尚未入库」并提供刷新；第 9 步对比时再次惰性解析。
- 解析必须带 `user` 条件，避免同 taskId 跨用户串数据；taskId 冲突时返回 `DEMO_TRACE_AMBIGUOUS`，不猜测。

### 8.3 示例标签与统计排除

- 每次修复运行解析出 `executionId` 后，写入一个固定的用户业务标签「示例数据」并绑定 root Trace；只在真实运行后产生，不在注册或启动时批量注入。
- 统计排除不依赖标签，而是按 `DemoRun.taskId` 集合过滤；这样标签被删除后统计口径仍然稳定，也避免标签写入影响高频 Trace 表。
- 排除 helper 统一返回 `OR: [{ taskId: null }, { taskId: { notIn: demoTaskIds } }]`，不能直接用 `NOT IN` 把没有 taskId 的历史记录一起排掉。
- 页面上标签走现有标签展示；「包含示例数据」开关默认关闭（即默认排除）。

## 9. 诊断与 Skill 优化建议

### 9.1 第 6 步：诊断

- 输入是第 4 步 Run 的 `executionId`（必要时用最新 root 重新解析）。
- 复用 `/fault` 页面背后的 agent-debug 诊断链路生成 `AgentDebugReport`；demo 提供固定问题与执行上下文，不要求用户再输入。
- 报告生成后调用现有 `freezeTraceReport` 逻辑写入 `DiagnosisRun`（`executionId` + `reportJson`），同一输入幂等（`user + requestKey` 唯一）。
- 若已有同 execution、同 interactions 哈希的完成报告，直接复用，不重复调用模型；页面明确显示「复用已有诊断」。
- 诊断失败或超时：步骤 `failed`，保留跳转 `/fault?taskId=...` 的手动路径；不自动重试模型。

### 9.2 建议提取

从诊断报告提取第 7 步建议：

| 来源 | 字段 | 用途 |
|-|-|-|
| 风险类发现 | `findings[].impact === "risk"`、`summary`、`evidence`、`correctionGuidance` | 生成 Skill 规则草稿 |
| 消耗类发现 | `findings[].impact === "recovered_cost"` | 提示无效消耗与可剪枝步骤 |
| 兜底 | 其它 `findings[].correctionGuidance` | 当没有 risk/recovered_cost 时展示，最多 3 条 |

- 服务端只做归一化与排序，不改写 LLM 结论；`correctionGuidance` 为空或没有发现时显示「本次未产生 Skill 建议」，不伪造条目。
- 每条建议带「证据」链接到 Trace 节点/断言 ID，用户能核对再决定是否采纳。

### 9.3 第 7 步：保存 v2

- 现有链路没有「把诊断建议直接写成 SkillVersion」的入口；`importDiagnosis` 只写 `SkillOptPlanItem.proposedEdit`。demo 不绕过工作台。
- 用户点「应用建议」时，把选中的 `correctionGuidance` 追加为 v2 草稿中的规则条目，跳转 `/skill-workbench` 预填该 Skill；用户编辑后按现有「发布为 vN」路径保存并激活。
- demo 服务端在发布后读取 `Skill.activeVersion` 与最新 `SkillVersion`，记录到 `DemoSession`/下一个 Run 的 `skillVersion`；版本号以数据库为准，不前端自增。
- 用户也可以完全手写 v2；demo 只校验「第 8 步使用的版本号高于第 4 步」，并在对比页展示实际版本。

## 10. 对比口径

### 10.1 三方列

| 指标 | 初始 | v1 修复后 | v2 修复后 | 数据来源 |
|-|-|-|-|-|
| 业务症状 | 4 个（来自 baseline） | 实际数量 + 新增回归 | 实际数量 | `DemoRun.acceptanceJson.symptomIds` / `regressions` |
| 验收 | 失败（预期） | 通过/失败 | 通过/失败 | `acceptance.passed` |
| 诊断发现 | — | 风险项与消耗项数量 | 未诊断则 — | 最新 `DiagnosisRun.reportJson` |
| Token / 成本 | — | `Execution` 实际值 | 实际值 | `Execution.tokens/cost` |
| 时长 | — | `Execution.latency` + run 总耗时 | 实际值 | Execution + `DemoRun.startedAt/completedAt` |
| 无效消耗 | — | 未通过轮次的 token/cost 全额 | 通过则为 0 | 由验收结果与 Execution 计算 |
| Trace | 无 | 1 条 root | 1 条 root | `executionId` |

- 默认取每个版本最新一次 Run；用户可手动选择历史 Run 对比。
- 缺失数据显示「—」并给出原因（未运行、Trace 未入库、未诊断），不用 0 冒充。
- 「无效消耗」定义必须写在页面上：验收未通过的修复轮次，其 token 与成本计入无效消耗；通过的轮次不计。工具错误数单独展示，不合并进成本。

### 10.2 与 `/version-analysis` 的关系

- MVP 在 demo 页自建简化对比卡，直接读取 Run 与 Execution，不依赖版本标签。
- 不自动创建 `Tag(kind='version')`：标签是用户资产，demo 不应批量污染。
- 后续接入点：若用户愿意，可提供「为两次 Run 创建版本标签」按钮，把 trace 标签交给现有 `version-analysis` 聚合；接口和页面结构预留 `source: demo`，本期不实现。

## 11. 数据生命周期

### 11.1 结构

```
DemoSession（一次完整示例，重置后标记结束）
  |- baseline      -> DemoRun(step=baseline, version=none)
  |- Run v1 #1     -> taskId A
  |- Run v1 #2     -> taskId B（重跑）
  |- Run v2 #1     -> taskId C
  `- Run v2 #2     -> taskId D（重跑）
```

- 重跑不覆盖旧 Run；`(sessionId, step, version)` 下按 `startedAt` 排序取最新，历史全部保留。
- 每轮运行前按 Run 记录拉取 Skill 版本；Run 记录 `skillName/skillVersion`，避免重跑混用版本。
- session 绑定 `clientId`；一个用户可有多个 active session（不同客户端），页面默认进入最近一个，列表可切换。

### 11.2 重置

- 默认「重置示例」：`status=reset`、`currentStep=access`、`stateJson={}`，**保留 Run 与 Trace**。
- 下次进入 demo 创建新 session；旧 session 只可通过历史入口查看 Run。
- 客户端本地工作区由下一次 `baseline` 初始化时覆盖；重置本身不要求客户端在线。
- 不自动删除 Skill；patchCopilot 及其历史版本归用户，重置后可继续使用或在工作台回滚。

### 11.3 可选删除 Trace

- 仅当用户勾选「同时删除本次示例 Trace」并输入确认短语时执行。
- 范围严格按 `DemoRun.executionId/taskId`，只处理属于该 session、该用户的记录：
  - Execution 整棵树（root + `rootExecutionId=root.id` 的子行）；
  - 对应 `Session`（按 taskId）；
  - `DiagnosisRun`、`AgentDebugReport`、`AgentDebugSkillsAnalysis`（按 executionId）；
  - `TraceEvaluation`、`ExecutionTag`、`ExecutionSkill`、`Evaluation`（按 executionId；`Evaluation` 为 SetNull，需显式删除，不能依赖外键）；
- 不删除 `TraceThread`（现有系统没有清理路径），在结果提示中说明；不触碰 `ExperimentCase` 等用户资产，只解除关联。
- 删除前先列出将删除的 run/task/execution 数量，删除后返回逐项计数；失败项报告，不假装全部成功。

## 12. API 契约

所有接口要求登录用户；除注明外均按 `user` 隔离。

| 方法 | 路径 | 用途 | 关键约束 |
|-|-|-|-|
| `GET` | `/api/demo/coding` | 返回当前 session、步骤状态、可选客户端、就绪检查 | 无 session 时返回 `session: null` |
| `POST` | `/api/demo/coding/sessions` | 新建 session，确保 patchCopilot v1 存在 | `clientId` 必须属于当前用户 |
| `GET` | `/api/demo/coding/sessions/:id` | session + steps + runs + command 状态 | 非本人 404 |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/run` | 执行/重跑一步 | 只能操作 `currentStep`；返回 `{command, fallback}` |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/confirm` | 确认并推进 | 当前步骤必须 `awaiting_confirmation` |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/skip` | 显式跳过 | 记录 `skipped` 与原因 |
| `POST` | `/api/demo/coding/sessions/:id/steps/:step/retry` | 失败重试 | 清错误、生成新 Run |
| `POST` | `/api/demo/coding/sessions/:id/diagnose` | 触发/复用诊断 | 需要 round1 executionId |
| `GET` | `/api/demo/coding/sessions/:id/suggestions` | 提取 Skill 建议 | 来自最新诊断报告 |
| `POST` | `/api/demo/coding/sessions/:id/runs/:runId/report` | 命令行回退回报结果 | 用户会话或设备凭证 |
| `GET` | `/api/demo/coding/sessions/:id/compare` | 三方对比 | 支持 `baselineRunId/round1RunId/round2RunId` |
| `POST` | `/api/demo/coding/sessions/:id/reset` | 重置 | `deleteTraces` 需二次确认字段 |
| `GET` | `/api/demo/coding/skills/:name/versions/:version/artifact` | 客户端拉取 Skill 文件 | 仅 demo 客户端凭证；只允许 patchCopilot |

统一错误码：`DEMO_SESSION_NOT_FOUND`、`DEMO_STEP_OUT_OF_ORDER`、`DEMO_CLIENT_OFFLINE`、`DEMO_CLIENT_UNSUPPORTED`、`DEMO_RUN_IN_PROGRESS`、`DEMO_TRACE_PENDING`、`DEMO_OPENCODE_UNAVAILABLE`、`DEMO_STATE_CORRUPT`、`DEMO_DELETE_CONFIRM_REQUIRED`。

## 13. 安全边界

1. **不新增任意执行**：`RUN_DEMO_STEP` 只接受枚举 step 与引用；客户端本地再校验一次，未知字段直接失败。
2. **路径固定**：工作区、Skill 目录、日志目录全部由执行器模板生成，payload 不含路径。
3. **模型与网络**：OpenCode 使用用户已配置的执行模型；demo 不代配、不注入 key、不允许联网安装依赖。
4. **内容边界**：客户端只接受平台下发的 demo Skill 制品（固定名称 + sha256 校验）；不执行平台下发的任意代码或 URL。
5. **权限**：所有 demo API 校验 session 归属；客户端必须是当前用户、未解绑；管理员默认不能查看他人 demo session（沿用 trace 读范围规则）。
6. **删除**：默认不删；删除必须显式确认，且只按 session 关联的 taskId/executionId 精确操作。
7. **资源**：每个客户端同时只允许一个 demo run；命令有 TTL；结果 JSON 与日志有大小上限，超限截断并标注。

## 14. 失败、超时与并发

| 场景 | 表现 | 处理 |
|-|-|-|
| 命令未送达（客户端离线） | `DELIVERY_FAILED` | 步骤 `failed`，展示重新下发与命令行回退 |
| 命令超时未回执 | `EXPIRED` | 同上；不自动重发，避免重复跑 Agent |
| Agent 执行超时 | 客户端 kill 进程树并回报 `FAILED` | 保留 Trace（若有），可重跑 |
| 验收脚本自身异常 | `harnessError` | 提示重新初始化工作区；不算 Agent 修错 |
| Trace 2 分钟内未入库 | Run 成功但 `executionId` 为空 | 页面「Trace 待入库」+ 刷新；不阻塞下一步 |
| 诊断超时 | 步骤 `failed` | 保留手动 `/fault?taskId=` 路径 |
| 客户端忙碌 | `CLIENT_BUSY` | 提示本机有其他 Agent 任务，稍后重试 |
| 状态文件损坏 | `DEMO_STATE_CORRUPT` | 提供重置，不静默重建 |
| 用户连点/重复命令 | 同 runId 幂等 | 返回已有状态，不重复启动 |
| 多 tab 同时确认 | 状态机 CAS 更新 | 后到者收到 409，页面刷新到最新 |

## 15. 前端设计

- 路由：`src/app/(main)/demo/coding/page.tsx`，使用现有 `PageHeader` / `PageContainer`，视觉令牌全部来自 `globals.css`，不新增局部色板。
- 入口：`/quickstart` 顶部增加一张「端到端示例」横幅卡（不新增第 6 个 stage，避免改 `sm:grid-cols-5` 与中英两套数组结构），点击进入 `/demo/coding`。
- 步骤条：9 步常显，状态用「图标 + 文案 + 颜色」三重表达；`skipped` 明确标注；失败用语义状态色，不用主色做装饰。
- 单步面板：标题、预计耗时与调用成本提示、主按钮（运行/重跑/继续/跳过）、结果区、查看 Trace/诊断报告链接。
- 第 3 步：业务症状卡片列表，不含堆栈；文案强调「示例本来就有问题」。
- 第 4/8 步：失败时说明「Agent 本轮未修好」，与第 3 步文案区分；可查看 Trace。
- 第 6 步：问题与建议分组展示，建议可勾选带到第 7 步。
- 第 9 步：三列对比卡；每格标注数据来源与生成时间；缺失显示「—」。
- 客户端选择：在线客户端卡片（hostname、最后在线、是否支持 demo）；单客户端自动选中；不支持时展示回退命令与复制按钮。
- 轮询：运行中 2–3 秒轮询 session；终态停止；页面失焦不加速。
- i18n：`zh` / `en` 两套文案，与现有 `copy` 模式一致。

## 16. 文档与测试

### 16.1 公开文档（中文为准，英文跟随）

| 类型 | 文件 |
|-|-|
| Tutorial | `docs/zh/tutorial/platform/02-coding-demo.md`（#391 后空出的 02 位置） |
| How-to | `docs/zh/how-to/platform/coding-demo.md`（跑示例、重跑、重置、命令行回退） |
| Reference | `docs/zh/reference/platform/coding-demo-api.md` + 更新 `docs/zh/reference/reliability/client-control-api.md` 的 action 白名单 |
| Explanation | `docs/zh/explanation/platform/coding-demo.md`（生命周期、Trace 关联、隔离口径） |

同步 `docs/zh/*/navigation.md` 与 `docs/docs.json`；英文页面按现有覆盖率补齐或明确标注未翻译。

### 16.2 测试

- 单元：状态机（推进/跳步/重跑失效/跳过）、payload 白名单、对比聚合、重置与删除范围、建议提取。
- 路由：session 归属、clientId 校验、错误码、幂等回执。
- 客户端：用假 OpenCode 可执行文件与固定资产跑 baseline/round1/round2，验证快照恢复、验收解析、并发与重复命令。
- E2E：新增 case `006-coding-demo`，mock 模式跑完整 9 步；real 模式可选，记录每步耗时、Trace 数、诊断结果与对比数据。

## 17. 取舍与待确认

1. **Skill 下发不复用 `SkillDeployment`**：现有模式没有「demo 工作区」目标，强行扩展会改动既有下发语义；本期用固定的 demo 制品接口，后续可替换。
2. **不自动写用户标签**：标签是用户资产，demo 用派生系统标签；版本对比分析不与 demo 强绑定。
3. **步骤状态用 JSON**：不新增第三张表；若后续需要跨 session 统计步骤耗时，再拆表。
4. **执行始终在客户端**：保证「用户自己的 Agent、自己的机器」，代价是必须有在线客户端或命令行回退；这也是安全边界。
5. **OpenCode 为首个执行器**：与现有实验链路一致；其它运行时的 demo 适配不在本期。
6. 待确认：第 6 步诊断是否允许在 demo 内自动调用模型（成本更高），还是默认跳转 `/fault` 手动触发。本设计默认自动，保留手动回退。


## Storage Core 兼容升级

示例会话与运行记录沿用平台控制记录，按用户和工作区隔离。迁移 024 扩展记录类型约束，保留原有记录、索引、修订保护和制品引用。SQLite 在同一事务内复制控制记录表并核对外键，网络数据库通过各自的版本化迁移更新约束。

升级前按升级指南停写并备份事务库、ClickHouse 与制品。升级失败时用此次升级前的备份和对应应用版本一并恢复。验收包含旧记录读回、示例会话和 Run 写入，以及重复执行升级。
