## SOP: 因果锚定与输出校验（[S5] 因果节点标注 + [S6] 输出与校验）

<guideline>

## 产出定位

- [S5]：为每条确认条目标注故障现象、证据支持的原因角色和模式必填的附加节点，再标注 level/confidence/silent。
- [S6]：`output.json` 和完整候选处置齐备，且 verify_output.py 全 PASS。

## 锚定语义

- **故障现象**：确定已观察到的异常，沿用确认候选的显现事件。
- **触发条件**：找实际激活这次故障的输入、状态或事件。只有时间先后、一般约束或事后反证时省略。
- **直接原因**：找直接产生现象的动作、遗漏或机制。有证据才填写，同时在判定依据中引用它。
- **根本原因**：沿同一链追到证据支持的最早可纠正决策或原因。内部故障缺根因时移出清单。外部故障已由原始现象确认但根因未定位时，填 `root_cause: null`。
- 同一步可承担多个角色，逐项写清真实作用。缺失动作锚定实际跳过或继续的事件，并引用相关要求和后续状态。
- `fault_modes.py show <fm_id>` 的「发展过程（时间线）」给出附加节点相对根因和显现的顺序。按要求保留声明、需求和实际改变故障走向的中间步骤。

已在 S4 逐条写入的最终条目直接复用。本阶段只做同链去向、分组排序与协议检查，不把候选再次分析一遍，也不重写已经满足协议的字段。

## 读取边界

输出字段按 `assets/output.md` 的完整示例组装。模式附加节点只查一次 `fault_modes.py show <fm_id>`，不要为确认字段再次读取 TOML 或校验器源码，也不要导入内部模块探测结构。使用已加载的原文和判据直接回写候选与 output.json；提交命令给出实际错误时再修正对应字段。逐字引文集中在判定依据，未确认与未纳入清单的理由保留在候选中。

## 静默判定（机械）

只查显现点节点的 `error` 字段：有 failure/error/FAILED/Traceback → `silent=false`；无 → `silent=true`。不做语义改写；三档判据见 `python3 scripts/fault_modes.py rules`。

</guideline>

<instruct>

## [S5.1] 标注时间线节点

**Completion: 每条确认条目已按模式定位现象与有证据的角色，且保留必填附加点**

## [S5.2] 三档标注 level / confidence / silent

**Completion: 三档已按 `fault_modes.py rules` 的等级判据给出；每档判据说得出口，说不出者已降档；silent 已按机械判定**

## [S6.1] 组装 output.json

**Completion: 按 `assets/output.md` 写出 v4 产物，确认项都有发展过程、判定依据、修复与复测，影响有据才填写**

- `summary` 用 2–3 句纯文本从用户视角说明这次实际发生了什么，每个数组项只写一句。先写结果或偏差，再补已证实的原因或结果，避免复述标题和内部术语。
- `development` 为四角色对象。只在有原文支持时填触发条件和直接原因，引用对应事件。模式指定的声明、需求写在 `additional_points`。
- `evidence` 与 `development`、`impacts` 同级。逐条引用根因和故障定性的原文。每条用一句通俗的 `explanation` 说明支持什么判断，`quote` 保留逐字原文。声明的核查结论写在故障现象说明，普通约束和反证保留在判定依据。
- `impacts` 逐条写此故障造成的后续影响，区分已证实后果和潜在风险。每条都引用故障发生当步或后续事件的原文。没有可核对的影响时省略。
- `fix.actions` 按 `assets/output.md` 的维度范围、边界与写法逐条生成，列举的改进方向与示例均可扩展。每条 `action` 用 1–3 句写清修改哪个对象的哪个步骤或机制、具体加入或替换什么、何时生效以及如何解决或缓解本次故障。按实际修改对象选择 Skill、Harness、工具、模型、输入或环境，优先纠正根因，再按需补检测、防护与恢复。只选择证据支持的方向，未知实现按功能定位并明确为建议。最终用一条 `fix.verification` 说明复跑场景、应观察的行为和通过标准。

提交前逐条核对建议。删去维度标签后，读者仍须知道改哪里、改什么、什么时候执行。只有“优化、加强、完善、增加校验”而没有具体内容时重写；多个维度重复同一修改时合并。检查建议是否照搬示例、错误归类、把模型一次出错当作能力不足，或要求用户重新提供已经明确的需求；出现这些情况时依据原文修正。增加重试或额外调用须给出适用与停止条件。

- 每个展示字段保留实际信息。节点说明只交代它的作用，逐字引文集中在判定依据。候选保留确认结论与处置理由，避免重复撰写。

## [S6.2] 提交核查并校验

**Completion: output.json 和候选处置齐备，verify_output.py 全 PASS（`--nodes` 与 `--candidates` 都带上）**

平台运行先完成会影响结论的复核与计算，再用一次工具调用提交核查和校验。收到「诊断产物校验通过」后直接用一句话结束。校验成功即完成，后续工具调用只在命令失败时用于修正具体失败项。

```bash
python3 scripts/diagnosis_stage.py review --require-disposition &&
python3 scripts/diagnosis_stage.py verify --require-disposition
```

独立运行使用以下命令。

```bash
# --nodes 给**覆盖全部显现点**的视图（[S2] 落盘的就在手边）：L1 兜底后的 nodes_L1.json 已是全量；
#   L1 只是子集、显现点不在其中时，先 trajectory.py … nodes --level 2 --out nodes_L2.json 再传它——附上才能跑 CHECK12
#   （silent 与"显现点是否真报错"的机械一致性）
# --candidates 必带：[S3.3]/[S4.4] 落盘的候选列表，附上才能跑 CHECK13（每条候选都有闸门结论、确认条目可追溯到已确认候选）
python3 scripts/verify_output.py --trajectory trajectory.json --output output.json \
  --nodes nodes_L1.json --candidates candidates.json --require-disposition
```

输出结构见 `assets/output.md`；信息边界：只引用轨迹内事件，注入/标注元数据禁止出现。校验覆盖：节点可解析、fm_type 在词表内、level 合法、发展节点与事件匹配且符合模式顺序、去重。有 FAIL 先修复再校验。

</instruct>

<constraint>

- ALWAYS 按 `fault_modes.py show` 的落点填根因——NEVER 默认填候选自身（上游根因全漏是本步最典型错误）。
- ALWAYS 检查根因前移、自定义节点时序和引用的事件。
- NEVER 对 silent 做语义改写，NEVER 在校验有 FAIL 时交付。

</constraint>

<condition>

- IF 某条缺少模式必填的附加节点，或内部故障定位不到根因，THEN 移出清单，理由保留在候选中。
- IF 无确认条目，THEN 空清单 `[]` 与候选处置是合法交付。
- IF 没有高、中、低可疑候选且跳过根因核查，THEN 平台运行直接结束模型任务，由平台提交空清单和核查快照并校验；独立运行输出 `[]` 并保留初筛排除记录。

</condition>

<patch>

- DO NOT 让被否决候选消失——必须以理由（recovered / not_an_error / duplicate / infrastructure_fault / 证据不足）保留在 `candidates.json` 中。

</patch>
