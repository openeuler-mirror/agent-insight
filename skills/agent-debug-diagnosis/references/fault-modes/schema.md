# 故障模式体系（三级 · 可扩展）

## 使用约定

> 每个候选节点要过的不是"有没有错"，而是"它可能涉及哪些模式、风险多高"；
> 风险评估产出 `level`，结论在根因阶段（[S4]）产生。
> 模式清单、路由表、必填字段都由脚本从文件系统算出——新增或修改模式不需要改任何脚本，也没有要同步的视图文件。

## 两个大类

| 大类 | 含义 | 子类（目录名） |
|---|---|---|
| **外部类** external | 故障源在 agent 之外：坏信息或坏事件进入上下文 | 记忆 `mem` · 工具 `tool` · 输入 `input` · 上下文 `ctx` |
| **内部类** internal | 故障源在 agent 自身处理链 | 感知 `sense` → 判断 `judge` → 规划 `plan` → 执行 `exec` |

内部类四子类是**同一条处理链**（感知→判断→规划→执行），链序即因果先后：
上游模式是下游模式的成因，同点多候选取链头（取舍规则见 `scripts/fault_modes.py rules`）。

## 五维分组

分类层级为大类 → 维度 → 子类 → 具体模式。维度映射由 `assets/fault-dimensions.json` 定义，模式查询和 Web 共用。

| 大类 | 维度 | 子类 |
| --- | --- | --- |
| 外部类 | 输入 | 输入 `input`、记忆 `mem` |
| 外部类 | 工具 | 工具 `tool` |
| 外部类 | 上下文 | 上下文 `ctx` |
| 内部类 | 规划 | 规划 `plan` |
| 内部类 | 执行 | 感知 `sense`、判断 `judge`、执行 `exec` |

异常分析的分布图和结果清单按上述五维聚合。未归类模式在结果清单列为“其他”，数量在图下单独注明。内部处理链的感知→判断→规划→执行顺序继续用于因果定位。

## 目录结构

```
references/fault-modes/
  schema.md          本文件（体系说明 + 字段定义）
  rules.md           所有模式共用的规则（level / origin / constraint / 双路 / 取舍 / 验收纪律）
  <category>/<sub>/<fm_id>.toml   每个模式一个文件：文件名 = 模式 id，目录 = 分类
```

## 脚本接口（agent 与 subagent 都用这个取定义）

```bash
python3 scripts/fault_modes.py list                      # 三级分类总览（[静默故障] / [可静默] 标记）
python3 scripts/fault_modes.py brief --cat internal      # 紧凑清单（--sub judge 按子类）
python3 scripts/fault_modes.py show judge.causal_error   # 单模式完整定义（[S3] 看定义与现象，[S4] 看诊断）
python3 scripts/fault_modes.py routing                   # 信号 → 模式 路由表；--signal <信号 id> 精确反查
python3 scripts/fault_modes.py signals                   # 已注册的信号清单（模式文件 signals 字段的词表）
python3 scripts/fault_modes.py rules                     # 通用规则
python3 scripts/validate_fault_modes.py [FILE ...]          # 合法性校验（改完模式文件必跑；只查某几个文件就带路径）
```

## 模式文件格式（TOML，`schema = "fm/3"`）

一个模式一个 `.toml` 文件。**id、大类、子类、链序都不写在文件里**——它们由文件名和目录推出，维度由子类映射得到
（`internal/judge/judge.causal_error.toml` → id `judge.causal_error`，内部类，判断环节）。

### 字段

顶层 6 个字段必须写在任何 `[表]` 之前（TOML 会把写在表后面的键静默归进那个表，`check` 会报错）。

| 键 | 必填 | 取值 | 用在哪 |
|---|---|---|---|
| `schema` | 是 | 固定 `"fm/3"` | 结构版本；只有改结构时才动 |
| `name` | 是 | 非空中文短语 | `list` / `brief` 的中文名，报告「模式」行 |
| `silent_fault` | 是 | `always` / `never` / `either` | 见下表；`list` 的标记、`brief` 的「静默」列、[S4] 的确认依据 |
| `signals` | 是（可为 `[]`） | 规则引擎信号 id 数组 | **路由表的唯一来源**；只能填已注册且可路由的英文 id（词表 = `fault_modes.py signals`；信号定义在 `scripts/signals/`，见 `references/signals.md`），中文描述属于 `observes` |
| `definition` | 是 | 一段话 | 一句话定义该故障的本质；[S3] 判断「套不套得进」看它 |
| `observes` | 是（非空） | 字符串数组，一条一个现象 | 该故障在轨迹里长什么样；[S3] 对号入座 |

`silent_fault` 三态（「静默」指显现点节点本身有没有报错）：

| 值 | `brief` 显示 | 含义 | 对 [S4] 的含义 |
|---|---|---|---|
| `always` | 总是 | 这类故障**总是静默**发生（静默故障） | 不能用「节点没报错」否定，走两级独立证据 |
| `never` | 从不 | 必带报错 | 节点没有报错即可否定 |
| `either` | 皆有 | 静默或报错都有 | 没报错不足以否定；报错是有效线索 |

表（按下面的顺序写）：

| 表 / 键 | 必填 | 取值 | 用在哪 |
|---|---|---|---|
| `[diagnosis]` `method` | 是 | 方法论：查什么、怎么查 | **[S4] 唯一的检索方法**，第一人称可执行动作 |
| `[diagnosis.manifestation]` `desc` | 是 | 如何定位可观察的故障现象 | [S4] 定分组显现点 |
| `[diagnosis.trigger]` `desc` | 否 | 本模式从什么证据定位实际触发条件 | [S4]/[S5] 仅有证据时填 |
| `[diagnosis.direct_cause]` `desc` | 否 | 本模式从什么证据定位产生现象的直接机制 | [S4]/[S5] 仅有证据时填 |
| `[diagnosis.root_cause]` `desc` | 是 | 如何定位证据支持的最早根本原因 | [S4] 锚定 origin |
| 各角色 `example` | 否 | 一个最小示意 | 给人和模型查看 |
| `[[bounds]]` `fm` / `distinguish` / `note` | 否（可多条） | 相邻模式 id / 一句话差异 / 决胜或适用边界细则 | 同点多候选取舍时防混淆；同一模式只列一条 |
| `[level]` `high` / `medium` / `low` | 否 | 该档在本模式下的判据 | [S3] / [S5] 定级；没写的档用 `rules.md` 通用判据 |
| `[timeline]` `order` | 可选。有自定义节点时必填 | 声明附加节点相对根因和显现的顺序 |
| `[[timeline.nodes]]` `id` / `category` / `label` / `description` / `required` | 可选 | 声明一个可以定位到真实轨迹事件的节点。类别和说明必填，标签默认取类别 |

自定义节点只属于 `development.additional_points`。其 ID 由模式作者定义，不能与四个角色或 `progression` 重复。`order` 须列出自定义节点与根因、显现的相对顺序，如 `["requirement","root_cause","manifestation"]`。发展节点可在根因之后加入，显现点收尾。每个自定义节点 ID 最多出现一次。模式可声明必填的需求或声明。普通约束和反证写入判定依据。区间与独立的额外报告字段不属于该协议。

### 骨架

```toml
schema = "fm/3"
name = "中文名"
silent_fault = "always"            # always / never / either
signals = ["completion_claim"]     # 没有信号就写 []
definition = '''
这个故障是什么、不是什么（判据句，不写"可能""也许"）。
'''
observes = [
    "一条一个现象",
    "每条都是轨迹里能直接看到的特征",
]

[diagnosis]
method = '''
查什么、怎么查（第一人称可执行的动作），以及该模式特有的判别步骤。
'''

[diagnosis.root_cause]
desc = "origin 落在哪一步；只写比 rules.md 通用规则更严或更宽的部分。"
example = "最小示意（不引用评测案例名）。"

[diagnosis.manifestation]
desc = "显现点取哪一步。"
example = "最小示意。"

[diagnosis.direct_cause]
desc = "可选。说明有证据时如何定位产生现象的直接机制。"

[[bounds]]
fm = "相邻模式.id"
distinguish = "一句话差异"
note = "决胜或适用边界细则（可选）。"

[level]                            # 可选：只写与通用判据不同的档
high = "该档在本模式下的判据。"

[timeline]
order = ["requirement", "root_cause", "claim", "manifestation"]

[[timeline.nodes]]
id = "requirement"
category = "需求"
label = "未满足的需求"
description = "定位原始需求引入的真实事件并说明未满足之处。"
required = true

[[timeline.nodes]]
id = "claim"
category = "声明"
label = "被核查的声明"
description = "定位声明出现的真实事件，并摘录原文。"
required = true
```

### 写作要点

- `definition` / `observes` 写判据，不写概率词；`observes` 一条一个现象，不要把几个现象挤在一条里。
- `method` 是动作（"以需求条目为锚做关键词族检索"），不是描述（"应当检查需求"）。
- `origin` / `level` / `constraint` / `silent` / `confidence` 的术语含义见 `rules.md`，这里不重新定义；
  模式特有的补充规则（比通用规则更严或更宽的部分）写进 `root_cause.desc` 或 `method`，不另起小标题。
- 散文值用多行字面量 `'''…'''`：中文里的引号、反斜杠、`#` 都不用转义；值里不要出现连续三个单引号。
- 文件行宽控制在 84 列以内（`show` 原样输出，折行处放在句读之后）。
- `example` 不引用评测集里的案例名，避免评测泄漏。

## 没有匹配模式时：`custom.<名称>`

模式库不可能穷举。如果某条候选的现象、诊断方法都与现有模式不同，**不要硬套最接近的模式**——
那会把它的专属判据（查什么、origin 落哪）套错，产出错误锚定。用一个自定义模式名：

```
custom.<snake_case 名称>        # 例：custom.silent_truncation_misread
```

`custom.*` 是**合法 fm_type**，`verify_output.py` 照常校验其余字段（evidence / origin / timeline / fix 一个不少），
报告照常渲染（中文名取该条 `note`，所以 note 要写清它是什么）。

什么时候该用：

- 现象确实存在，但路由到的模式其定义与 `diagnosis` 都不适用；
- 一条候选跨了多个模式且无法归并（先按 `rules` 的同点多候选取舍，仍不可归并才自造）。

什么时候不该用：

- 只是没查库 → 先 `fault_modes.py brief` 过一遍；
- 只是现象相似但判据不同 → 用原模式，别自造；
- 为了规避校验 → `custom.*` 只豁免词表，不豁免任何字段。

自造之前先看一眼 `custom.*` 是不是已经出现过：`python3 scripts/fault_modes.py suggest --output output.json`
会列出本次用到、但尚未沉淀进库的 `custom.*` 模式。反复出现的，按下一节沉淀成正式模式。

## 新增一个模式

**只加一个文件。** 清单、路由表、词表、必填字段、报告中文名全部由脚本从文件算出。
（唯一例外：新子类要在 `scripts/fault_mode_registry.py` 的 `SUBCATEGORY_ORDER` 登记，链序随之确定。）

1. 在 `references/fault-modes/<category>/<subcategory>/` 下新建 `<前缀>.<名称>.toml`。
   文件名去扩展名就是 id：**只能小写字母和下划线**（不能有数字、不能三段）。
2. 照「模式文件格式」写全字段（最省事：复制一个同子类的文件再改）。
3. `python3 scripts/validate_fault_modes.py`——结构、`signals` 是否已注册、分界指向、目录位置都会校验，错误信息会指出是哪个字段。
   想路由的信号还不存在时，先按 `references/signals.md` 加信号插件（同样只加一个文件）。
4. 没有第 4 步：模式查询、`verify_output.py` 与 Web 展示自动纳入。

## 修改一个模式：改哪个字段影响什么

| 改动 | 影响的范围 |
|---|---|
| `signals` | 路由表（`fault_modes.py routing`）——[S3] 哪些信号会把候选送到这个模式 |
| `definition` / `observes` | [S3] 评估时的对号入座 |
| `diagnosis` | [S4] 的检索方法与 origin / 显现点落点 |
| `silent_fault` | [S4] 能不能用「节点没报错」否定；`list` / `brief` 的标记 |
| `level` | [S3] / [S5] 定级 |
| `bounds` | 同点多候选取舍时的区分 |
| `timeline` | 单点节点定义、顺序和必填规则，含模式自定义的声明节点 |
| `name` | `list` / `brief` / `show` 与报告里的中文名 |

脚本不读的内容一律不存在：写在文件里的未知键会被 `check` 拒绝（写了不读 = 静默无效，比报错更危险）。
改完同样跑 `validate_fault_modes.py`。
