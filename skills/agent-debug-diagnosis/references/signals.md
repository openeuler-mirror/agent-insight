# 信号（signals）— 规则引擎的可插拔检测器

信号 = `trajectory.py` 规则引擎在轨迹上机械识别出的状态（报错、完成声明、重复命令……）。节点视图的 `sig:` 位、`stats` 的
`signals` 计数、模式库的 `signals` 路由都来自它。

**一个信号一个插件文件**：`scripts/signals/<信号 id>.py`。文件系统即注册表——加信号 = 加文件，删信号 = 删文件。
`scripts/trajectory.py` 里没有任何信号的检测逻辑；`scripts/signal_engine.py` 只负责发现、校验、排序、运行插件。

| 入口 | 作用 |
|---|---|
| `python3 scripts/fault_modes.py signals` | 已注册的信号清单（id / 中文名 / 类别 / 强度 / 接住它的模式）——这就是模式文件 `signals` 字段的词表 |
| `python3 scripts/fault_modes.py signals --doc` | 每个信号附一句定义与插件文件名 |
| `python3 scripts/fault_modes.py routing --signal <id>` | 按信号反查接收它的模式 |
| `python3 scripts/validate_fault_modes.py` | 模式库合法性：`signals` 是否已注册、有没有孤儿信号、信号插件本身是否完好 |

这里不罗列信号清单——用 `fault_modes.py signals` 现查，写在文档里的清单会过期。

## 插件文件

```python
"""掩盖的失败：status=success，但输出里有硬失败文本或非零退出码。"""   # 首段 = 一句话定义

import re

SPEC = {
    "id": "masked_failure",          # 须等于文件名
    "name": "掩盖的失败",             # 中文名
    "kind": "event",                 # event | context | trace | post_merge
    "source": "hard_error",          # hard_error（硬报错）| risk_sweep（风险扫描）
    "strength": 0.7,                 # 默认强度 (0, 1]
}
HARD_ERR_TEXT = re.compile(r"(Traceback|FAILED|AssertionError|panic|Segmentation)", re.I)
EXIT_HINT = re.compile(r"(?:exit:|EXIT_CODE=|exit code[:=])\s*([1-9]\d*)", re.I)


def detect(e, ctx):
    out = str(e.get("output") or "")
    if e.get("status") == "success" and (HARD_ERR_TEXT.search(out) or EXIT_HINT.search(out)):
        yield ctx.hit(e, quote=ctx.quote_for(e))
```

### SPEC 字段

| 键 | 必填 | 取值 | 含义 |
|---|---|---|---|
| `id` | 是 | 小写字母 / 数字 / 下划线 | 须等于文件名；模式文件的 `signals` 填它 |
| `name` | 是 | 中文短语 | `fault_modes.py signals` / `routing` / `show` 显示的中文名 |
| `kind` | 是 | 见下表 | 决定 `detect` 的入参与能看的东西 |
| `source` | 命中类必填 | `hard_error` / `risk_sweep` | 命中归哪条泳道（候选的 `lane`：hard / silent）；hard_error 类先运行 |
| `strength` | 命中类必填 | (0, 1] | 默认强度；单次命中可用 `ctx.hit(strength=...)` 覆盖 |
| `requires` | 否 | 信号 id 数组 | 读别的信号的命中前先声明；引擎保证它先运行 |
| `routable` | 否（默认 true） | bool | false = 不参与路由：模式文件不能填它，也不做孤儿检查 |
| `hidden_in_view` | 否（默认 false） | bool | 不占节点视图的 `sig:` 位（status_or_error 由 `error` 标志表达） |
| `merge_key` | 否（默认 true） | bool | false = 不作为相邻候选并簇的共享信号 |
| `marker` | 仅 post_merge | bool | 不给候选加信号，只打一个布尔标记（须同时 `routable = false`） |

### kind 与 detect 约定

| kind | 引擎怎么调 | 能看什么 | 现有例子 |
|---|---|---|---|
| `event` | 每条事件调一次 `detect(e, ctx)` | 只有当前这一条 | status_or_error、masked_failure、completion_claim |
| `context` | 每条事件调一次 `detect(e, ctx)` | 前后步骤 `ctx.event_at(step)`；`requires` 里声明的信号命中 | claim_after_failure |
| `trace` | 整条轨迹调一次 `detect(ctx)` | 全部事件 | repeated_command |
| `post_merge` | 每个合并后的候选调一次 `detect(cand, ctx)` | 候选 + 全部事件；yield 自己的 id = 追加进候选的 `rules` | cluster、infrastructure_hint、recovered（marker） |

`ctx` 助手：`ctx.hit(e, strength=None, quote="")`（命中只能用它造）、`ctx.text_of(e)`、`ctx.norm_cmd(s)`、
`ctx.quote_for(e, pattern=None)`、`ctx.event_at(step)`、`ctx.events`、`ctx.goal`、`ctx.hits_of(id)` / `ctx.hit_at(id, step)`。
`ctx.goal` 来自归一化任务目标，供上下文和全轨规则与已知交付对象做对照。
越界——event 类读前后步骤、读没声明的依赖、自己拼命中 dict——直接报错并点名插件，不会静默给空结果。

## 增 / 删 / 改一个信号

- **新增**：加 `scripts/signals/<id>.py` → `fault_modes.py signals` 立刻出现 → `validate_fault_modes.py` 报「孤儿信号」（还没有模式接住它）
  → 给相关模式的 `signals` 加上这个 id → 通过。引擎与模式库两头都不用改代码。
- **删除**：删文件 → `validate_fault_modes.py` 点名还在引用它的模式文件（`X: signals 含未注册的值 '…'`）与 `requires` 了它的插件。逐个清掉。
- **修改判据 / 强度 / 中文名**：只改那个文件，模式 TOML 不用动。

`validate_fault_modes.py` 与信号有关的报错：插件加载失败；SPEC 非法（未知键、kind 非法、id 不等于文件名、marker 没标
`routable = false`）；`requires` 指向未注册的信号或成环；模式 `signals` 含未注册或不参与路由的值；孤儿信号。
规则引擎遇到注册表有错会直接终止并点名插件，不会带着残缺的信号库继续扫描。
