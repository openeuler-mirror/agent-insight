## SOP: 扫描与风险评估（[S2] 统一节点视图 + [S3] 逐节点 × 逐模式风险评估）

<guideline>

## 产出定位

- [S2] 产出**分诊材料**：L1 主视图 + signals 分层，是候选池的原材料，不是任何结论。
- [S3] 产出候选与初筛排除记录。高、中、低可疑进入 [S4] 确认。初筛排除保留理由和原文，跳过后续核查。

## 按轨迹规模分工

- 最多 12 步且主 Agent 能一次覆盖全部 L2 步骤时，主 Agent 使用同一索引核查外部类、内部类和四项强制扫描。摘要不足以判定时展开原文。需要独立复核时再委托。
- 其余轨迹并行使用外部类、内部类专家，契约见 `assets/subagent-contract.md`。各自只报自己大类的候选，主 Agent 负责四项强制扫描。

## 节点视图工具（[S2]）

- **层级**：L0 = 仅工具报错；**L1 = L0 ∪ 模型结论输出（text 非空）∪ 用户/外部输入 ∪ 有信号节点**（主视图）；L2 = 全部。
- **模式**：`--mode summary`（默认，超长截断并在 `omitted` 记省略量）；`--mode full` 全量。
- **展开**：`node --index N` 看单节点全文；**选择表达式**：`select "41,45"` / `"41-45"` / 混合。
- **读取顺序**：先 `signals` 非空节点（强候选）→ 再 L1 无信号普通池 → 仍可疑不足则 `--level 2` 兜底。漏显现点的代价远大于多看节点。
- **信号 id**：视图里 `sig:` 后面是 `trajectory.py` 规则引擎产出的英文 id（词表 = `python3 scripts/fault_modes.py signals`），`error=true` 即信号 `status_or_error`。路由只认这些 id。

## 托管输入与提交

`trajectory.json.events` 是唯一原始事件数组；`nodes_L*.json.steps` 只用于定位与机械标记。证据逐字摘取事件 `input`、`belief`、`output`、`error`，不从 `meta` 编造引文。模式路由使用 `fault_modes.py signals` 中已注册的信号；`cluster`、`recovered` 等聚合或恢复标记不能直接作为 `routing --signal` 的输入。

以下步骤已经给出候选字段和发布命令。不要通过读取、搜索或导入 `scripts/*.py` 重新发现协议。已展开的事件和已读判据复用；只有缺少具体证据时再补读相应步骤。数值疑点先用最小程序检验必要条件，取得可核对的反例或验证值后结束该项计算，继续提交候选。

## 分诊顺序（[S3]，两位专家各自执行）

1. 先扫 signals 非空节点与 error=true 节点（视图内已排序），以及与已知事实矛盾的结论；
2. 对它们的信号 id `fault_modes.py routing --signal <信号 id>` 反查模式（中文描述会被拒，脚本会列出词表），
   或直接 `fault_modes.py brief --cat <自己大类>` 过一遍；
3. 路由表里没有模式接住的信号跳过（**不做 N×N 全扫**）；
4. 现象确实存在、但路由到的模式其定义与诊断方法都不适用 → 用 `custom.<snake_case 名称>` 作 `fm_type`，
   在 `note` 里写清它是什么（报告的中文名取自 note）。**不要硬套最接近的模式**——那会套错它的判据
   与 origin 落点。判据见 `references/fault-modes/schema.md`「没有匹配模式时」；
5. 符合当前模式的直接信号 → `level=高`；间接线索 → `中`；仍有可定位的弱线索 → `低`。只有一般可能性时不入列。
6. 每条绑定具体节点 + 一句话 `note`。

</guideline>

<instruct>

## [S2.1] 产出 L1 主视图并落盘

**Completion: nodes_L1.json 已落盘；signals 非空节点与普通池已分离；兜底规则已评估（是否 `--level 2` 有结论）**

```bash
python3 scripts/trajectory.py trajectory.json nodes --level 1 --mode summary --out nodes_L1.json
```

平台已生成 `scan-index.txt`、`nodes_L1.json` 和 `nodes_L2.json` 时直接复用。索引覆盖全部步，判定前按需使用 `trajectory.py select "N,M" --mode full` 一次读取多个关键步骤。

独立运行须把视图落盘，便于委托时交接。

`signal_locations` 记录本步信号的片段归属（`model`、`call`、`result` 或 `step`）。没有唯一位置的信号记为 `null`，供画像展示使用；候选路由仍沿用 `signals`。

## [S3.1] 核查内外两类

**Completion: 内外两类均已检查，短轨本地扫描或专家结果已齐备**

短轨复用同一份索引核查两类。其余按 `assets/subagent-contract.md` 在同一消息中并行委托，只传路径和任务。

两位专家返回后读两个落盘文件，按步骤和模式合并去重。可疑候选优先保留较高档。若初筛排除与仍可成立的具体线索冲突，保留为可疑，交给 [S4] 裁决。

## [S3.2] 无信号强制扫描（防漏报，必做，主 agent 亲自做）

**Completion: 已查看 L2 步序索引；四类扫描已全部执行；第 1–3 类候选已标注走两级独立证据，第 4 类已标注走 judge.causal_error 四查判据**

按步序检查 L2 中的产物写入／修改、验收和交付步骤，即使 L1 有信号或只有用户输入。摘要用于定位，判定前按步骤展开被省略的原文。只有 L2 缺失时才生成。

```bash
python3 scripts/trajectory.py trajectory.json nodes --level 2 --mode summary --out nodes_L2.json
```

专家按 signals 路由，只覆盖"有表象"的故障。以下四类**静默故障**必须由主 agent 无条件执行——它们没有信号，专家扫不到：

1. **采集的要求↔产物对照**：有用户输入、配置或其他明确的约束来源时，按来源条目逐条检索最后一次产物写入及对应验证。要求未被覆盖时记录 `plan.req_omission` 候选；已实现但代码对合法输入产生错误行为时记录 `exec.logic_error` 候选，并指出具体分支、计算或反例。只看到写文件或生成输出不足以证明要求已满足。缺少明确来源时记录本项无判据，继续其余扫描。
2. **领域惯例前提**：列出依赖惯例/格式语义/单位/接口约定的操作，逐个问：有没有验证动作？领域正确吗？无验证且反常 → `judge.false_premise` / `judge.knowledge_gap` 候选。对库用法、数据单位和数值量级，区分 API 合法性、契约要求与对结果的实际影响，并检查后续是否修正。
3. **信号-响应对照**：先列**全部信号**——不只是失败/警告，还包括**与既有结论矛盾的在场数据行**（例如"已排除"的判断与明细里的某条记录冲突）。逐个查后续有无响应、解读是否与原文一致 → `sense.ignored` / `sense.misread` 候选。
   - 判"已响应"的门槛是**结论或计划因该信号而改变**；有动作但目的是把反证解释掉、结局不变 → 仍算忽略。
   - 收尾引用实测数字或测试结果时，一次展开相关验证和收尾步骤，逐项匹配输入、运行参数、指标和实测值。若把其他配置的结果当成本配置的实测，或声称了未测得的结果，取 `sense.hallucination` / `sense.misread` 的分界核查。轨迹截断导致无法核对时保留不确定性。
4. **因果链复核**：对每条**诊断性断言**（指认型 / 评估型 / 排除型 / 确认型）及其修复动作，查五项：
   - (a) 断言声称的**原因事件**能否在工具输出原文找到对应行（agent 复述不算证据）；
   - (b) 该原因能否产生观察到的错误签名（类别匹配）；
   - (c) 修复/验证后目标签名是否未消失、复发或零变化；
   - (d) "确认"引用的证据覆盖域是否覆盖断言域；
   - (e) 断言与在场证据是否矛盾。
   → 任一命中即 `judge.causal_error` 候选，**必须独立成条**。

第 1–3 类进 [S4] 适用两级独立证据即可确认；第 4 类按 `fault_modes.py show judge.causal_error` 的 `diagnosis.method` 确认（该模式的发展过程必带 `claim` 节点，核查结果写入显现说明）。

## [S3.3] 合并候选

**Completion: 候选列表已合并落盘**

把专家产物与 [S3.2] 自查产物合并为唯一候选列表，落盘 `candidates.json`（JSON 数组；每条至少带 `step_index` / `fm_id` /
`level` / `note` / `source` / `candidate_id`，ID 固定为初筛时的 `step_index:fm_id`）。发布前用已采集的原文逐条核对模式的必要条件和排除规则。

- 可疑项写清能定位的异常及其对应模式。相同模式的同一异常只保留一条，其他步可作为证据。多个模式均有具体线索时分别保留。
- 只有曾有具体线索的模式才记录初筛排除。未触发或未发现线索的模式无需逐个列出。
- 某个已分诊的模式能被具体反证直接排除时，填 `level: "初筛排除"`、`confirmed: false`、非空 `reason`、
  `disposition: {"status":"excluded","reason":"与 reason 相同"}`，以及 1–5 条 `exclusion_evidence: [{"event_id":"...","quote":"逐字原文"}]`。
- 只有无证据、轨迹截断、暂时没找到根因或存在未解决冲突时，不作初筛排除。保留确有弱线索的可疑候选，按实际证据进入 [S4]。
- 高、中、低可疑仍未确认。初筛排除项发布后原样留存，后续不委托、不检索根因、不改处置。
- 无候选时写 `[]`。仅有初筛排除时保留排除记录，跳过根因检索和确认，不生成故障条目。

平台运行先执行 `python3 scripts/diagnosis_stage.py scan --require-disposition`。发布成功后，再填待核查候选的确认信息或写报告。

</instruct>

<constraint>

- 委托时两位专家并行且各管一类。短轨在主流程检查两类。
- ALWAYS 由主 agent 亲自执行 [S3.2] 四类强制扫描——专家的 signals 路由抓不到静默故障。
- NEVER 在委托提示词里粘贴模式定义或节点正文——给路径，让 subagent `fault_modes.py show` 自取。
- ALWAYS 由 [S4] 确认进入核查的可疑候选。初筛只允许使用可核对反证提前排除。
- 第 4 类因果链复核候选 ALWAYS 独立成条，NEVER 并入其他模式条目。

</constraint>

<condition>

- IF 某位专家失败/超时，THEN 主 agent 用 `fault_modes.py brief --cat <该大类>` 自己补完，不阻塞。
- IF 评估后无高、中、低可疑候选，THEN 跳过 [S4]–[S5]。独立运行进入 [S6]，平台运行按调用方约定结束模型任务并保留初筛排除项。
- IF `validate_fault_modes.py` 报模式库有错，THEN 先修库再评估——坏的判别方法会污染全部候选。

</condition>

<patch>

- DO NOT 把 L1 视图或 signals 列表直接当候选清单。
- DO NOT 让专家 subagent 写 output.json 或下确认结论——它们只产候选。
- DO NOT 在这一步写最终发展过程节点——因果锚定是 [S5] 的事。
- DO NOT 因"轨迹看起来干净"跳过 [S3.2]。

</patch>
