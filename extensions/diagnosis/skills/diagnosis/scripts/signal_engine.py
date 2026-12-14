#!/usr/bin/env python3
"""signal_engine — 信号注册表：发现、校验、运行 scripts/signals/<信号 id>.py。

一个信号一个文件，文件系统即注册表（与模式库同构）：加信号 = 加文件，删信号 = 删文件。
已注册的信号 id 就是模式库 `signals` 字段的词表——fault_mode_registry / validate_fault_modes.py 都从这里取，别处不维护清单。

插件文件（scripts/signals/<id>.py）：
    SPEC = {
        "id": "masked_failure",          # 须等于文件名
        "name": "掩盖的失败",             # 中文名（fault_modes.py signals / routing / show 用）
        "kind": "event",                 # event | context | trace | post_merge
        "source": "hard_error",          # 命中归哪条泳道：hard_error（硬报错）| risk_sweep（风险扫描）
        "strength": 0.7,                 # 默认强度 (0, 1]；单次命中可用 ctx.hit(strength=...) 覆盖
        # 可选项：
        # "requires": ["completion_claim"]  # 读别的信号的命中前先声明（引擎保证它先运行）
        # "routable": False               # 不参与路由：模式文件的 signals 不能填它（默认 True）
        # "hidden_in_view": True          # 不占节点视图的 sig: 位（status_or_error 由 error 标志表达）
        # "merge_key": False              # 不作为相邻候选并簇的共享信号
        # "marker": True                  # 仅 post_merge：不给候选加信号，只打一个布尔标记
    }
    def detect(...):                      # 按 kind 约定入参；命中则 yield
        ...

kind 与调用约定：
    event       detect(e, ctx)      逐条事件；只能看当前这一条
    context     detect(e, ctx)      逐条事件；可读前后步骤
    trace       detect(ctx)         整条轨迹跑一次
    post_merge  detect(cand, ctx)   候选合并后逐个判断：yield 自己的 id = 追加进候选的 rules；
                                    marker 插件 yield 一个真值 = 给候选打上标记

ctx 提供的助手（插件之间不互相 import，也不 import trajectory.py）：
    ctx.hit(e, strength=None, quote="")              造一条命中（自动带本信号的 id / source / 强度）
    ctx.text_of(e) / ctx.norm_cmd(s) / ctx.quote_for(e, pattern=None)
    ctx.event_at(step) / ctx.events                  仅 context / trace
    ctx.hits_of(信号 id) / ctx.hit_at(信号 id, step)  仅 requires 里声明过的信号

运行顺序（只影响同一步多个命中 quote 等长时取哪一个，不影响步号 / 信号 / 强度）：
hard_error 类先于 risk_sweep 类；被 requires 的先运行；其余按文件名。post_merge 在候选合并后按文件名运行。
写法说明见 references/signals.md。
"""

from __future__ import annotations

import importlib.util
import json
import re
import traceback
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, NamedTuple, Optional

KINDS = ("event", "context", "trace", "post_merge")
SOURCES = ("hard_error", "risk_sweep")
HIT_KINDS = ("event", "context", "trace")
SPEC_KEYS = ("id", "name", "kind", "source", "strength", "requires",
             "routable", "hidden_in_view", "merge_key", "marker")
HIT_ONLY_KEYS = ("source", "strength", "requires", "hidden_in_view", "merge_key")
POST_ONLY_KEYS = ("marker",)
_ID_RE = re.compile(r"^[a-z][a-z0-9_]*$")

Hit = Dict[str, Any]


# ---------------------------------------------------------------- 事件字段助手（视图与插件共用）
def text_of(e: Dict[str, Any]) -> str:
    """事件的可读文本：信念 + 输出 + 报错。"""
    return "\n".join(str(e.get(k) or "") for k in ("belief", "output", "error"))


def tool_evidence(e):
    """Return tool identity, command and result without scanning command text as output."""
    meta = e.get("meta") or {}
    out = str(e.get("output") or "")
    if e.get("event_type") == "tool_result" or meta.get("role") == "tool":
        args = str(e.get("input") or "")
        if args.startswith("{"):
            try:
                args = json.loads(args)
            except ValueError:
                pass
            if isinstance(args, dict):
                args = args.get("command") or args.get("cmd") or ""
        return meta.get("tool"), str(args), out
    head, sep, result = out.partition("\n->")
    tool = meta.get("tool")
    if tool:
        prefix = f"{tool}:"
        cmd = head.removeprefix(prefix).strip() if head.startswith(prefix) else str(e.get("input") or "")
        return tool, cmd, result.lstrip() if sep else ("" if head.startswith(prefix) else out)
    if out.startswith("$ "):
        command, _, result = out.partition("\n")
        return "shell", command[2:], result
    return None, "", ""


def result_text(e):
    result = tool_evidence(e)[2]
    if result.startswith("{"):
        try:
            fields = json.loads(result)
        except ValueError:
            return result
        return "\n".join(fields[key] for key in ("stdout", "stderr", "output")
                         if isinstance(fields.get(key), str))
    return result


def error_evidence(e):
    return "\n".join(filter(None, (result_text(e), str(e.get("error") or ""))))


_HARD_FAILURE = re.compile(
    r"^\s*(?:STDERR:\s*)?(?:Traceback \(most recent call last\):|FAILED(?:\s|$)|"
    r"(?:AssertionError|SyntaxError|IndentationError):|AssertionError\s*$|"
    r"(?:/[^\s:]+/)?(?:ba|da|z|k)?sh:.*\b[Ss]yntax error:|"
    r"ERROR:\s*Invalid `path` parameter:|panic:|Segmentation fault\b)", re.M)
_EXIT_FAILURE = re.compile(
    r"^\s*(?:\[\s*)?(?:EXIT_CODE\s*=|(?:exit(?: code)?|return code)\s*[:=])\s*[+-]?[1-9]\d*\b", re.I | re.M)


def is_masked_failure(e):
    result = result_text(e)
    return e.get("status") in ("success", "unknown") and bool(
        _HARD_FAILURE.search(result) or _EXIT_FAILURE.search(result))


def execution_scope(e):
    refs = (e.get("meta") or {}).get("source_refs") or [{}]
    return refs[0].get("executionId"), e.get("agent_name")


def command_key(e):
    tool, command, _ = tool_evidence(e)
    if command.strip():
        return (*execution_scope(e), tool, command.strip())


def norm_cmd(s: str) -> str:
    """命令归一化：压空白、截 160 字。"""
    s = re.sub(r"\s+", " ", s or "").strip()
    return s[:160]


def quote_for(e: Dict[str, Any], pattern: Optional[re.Pattern] = None) -> str:
    """取一条可引用的原文：给了正则取匹配处，否则取第一行非空文本。"""
    blob = "\n".join(str(e.get(k) or "") for k in ("output", "error", "belief", "input"))
    if pattern:
        m = pattern.search(blob)
        if m:
            return m.group(0)[:220]
    for line in blob.splitlines():
        line = line.strip()
        if line:
            return line[:220]
    return ""


# ---------------------------------------------------------------- 注册表
class Signal(NamedTuple):
    id: str
    name: str
    kind: str
    source: str
    strength: Optional[float]
    requires: tuple
    routable: bool
    hidden_in_view: bool
    merge_key: bool
    marker: bool
    doc: str
    path: str
    detect: Callable[..., Iterable[Any]]


class Registry:
    """一次加载的结果：已注册信号 + 加载/校验错误。errors 非空时 order / post_order 仍尽量可用。"""

    def __init__(self, signals: Dict[str, Signal], errors: List[str], broken: set):
        self.signals = signals
        self.errors = errors
        self.broken = broken                      # 加载失败的插件文件名（去扩展名）
        self.order = self._hit_order()
        self.stuck: List[str] = []          # requires 成环时解不开顺序的信号
        self.order = self._hit_order()
        self.post_order = sorted(s.id for s in signals.values() if s.kind == "post_merge")

    def _hit_order(self) -> List[str]:
        """运行顺序：hard_error 类先于 risk_sweep 类；被 requires 的先运行；其余按文件名。"""
        pending = {s.id: set(s.requires) for s in self.signals.values() if s.kind in HIT_KINDS}
        rank = {sid: (0 if self.signals[sid].source == "hard_error" else 1, sid) for sid in pending}
        out: List[str] = []
        while pending:
            ready = [sid for sid, req in pending.items() if req <= set(out)]
            if not ready:  # 成环：剩下的解不开顺序，原样记下（load_signals 据此报错）
                self.stuck = sorted(pending)
                out += self.stuck
                break
            sid = min(ready, key=lambda x: rank[x])
            out.append(sid)
            pending.pop(sid)
        return out

    def ordered(self) -> List[Signal]:
        """全部信号：产生命中的按运行顺序，其后是 post_merge。"""
        return [self.signals[i] for i in self.order + self.post_order if i in self.signals]

    def vocab(self) -> Dict[str, str]:
        """{信号 id: 中文名}——模式库 signals 字段的词表（含不参与路由的标记信号）。"""
        return {s.id: s.name for s in self.ordered()}

    def routable_ids(self) -> List[str]:
        return [s.id for s in self.ordered() if s.routable]

    def non_routable_ids(self) -> List[str]:
        """不参与路由的信号（标记信号）：模式文件的 signals 不能填，也不做孤儿检查。"""
        return [s.id for s in self.ordered() if not s.routable]

    def view_hidden_ids(self) -> set:
        """节点视图里不占 sig: 位的信号。"""
        return {s.id for s in self.signals.values() if s.hidden_in_view}

    def marker_ids(self) -> List[str]:
        """候选上的布尔标记位（视图里显示为信号，不参与路由）。"""
        return [i for i in self.post_order if self.signals[i].marker]

    def non_merge_keys(self) -> set:
        """不作为相邻候选并簇依据的信号。"""
        return {s.id for s in self.signals.values() if s.kind in HIT_KINDS and not s.merge_key}


def default_signal_dir() -> Path:
    return Path(__file__).resolve().parent / "signals"


def _import(path: Path):
    """按文件路径加载插件；不登记进 sys.modules（插件之间不互相 import）。"""
    spec = importlib.util.spec_from_file_location(f"fa_signal_{path.stem}", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"无法加载 {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _first_paragraph(doc: Any) -> str:
    """模块 docstring 的第一段，压成一行（fault_modes.py signals 的说明列）。"""
    return " ".join(str(doc or "").strip().split("\n\n")[0].split())


def _validate(stem: str, spec: Any) -> List[str]:
    """SPEC 的形状检查，返回问题列表（空 = 合法）。requires 指向的信号是否存在，在 load_signals 里跨插件查。"""
    if not isinstance(spec, dict):
        return ["缺 SPEC（或 SPEC 不是字典）"]
    bad: List[str] = []
    if not _ID_RE.match(stem):
        bad.append(f"文件名 {stem!r} 不是合法信号 id（小写字母、数字、下划线，以字母开头）")
    for k in sorted(set(spec) - set(SPEC_KEYS)):
        bad.append(f"SPEC 有未知键 {k!r}（写了脚本也不读；允许：{' / '.join(SPEC_KEYS)}）")
    sid = spec.get("id")
    if sid != stem:
        bad.append(f"id 须等于文件名（SPEC 里是 {sid!r}，文件名是 {stem!r}）")
    name = spec.get("name")
    if not (isinstance(name, str) and name.strip()):
        bad.append("name 为空或不是字符串——fault_modes.py signals / routing 显示的中文名就取它")
    kind = spec.get("kind")
    if kind not in KINDS:
        return bad + [f"kind 须为 {' / '.join(KINDS)}（现 {kind!r}）"]
    if kind in HIT_KINDS:
        for k in POST_ONLY_KEYS:
            if k in spec:
                bad.append(f"{kind} 类信号不接受 {k!r}（marker 只用于 post_merge）")
        if spec.get("source") not in SOURCES:
            bad.append(f"缺 source 或取值非法（现 {spec.get('source')!r}）"
                       f"——须为 hard_error（硬报错）或 risk_sweep（风险扫描）")
        st = spec.get("strength")
        if isinstance(st, bool) or not isinstance(st, (int, float)) or not 0 < float(st) <= 1:
            bad.append(f"缺 strength 或不在 (0, 1] 内（现 {st!r}）")
        req = spec.get("requires", [])
        if not isinstance(req, (list, tuple)) or not all(isinstance(x, str) and x for x in req):
            bad.append("requires 须为信号 id 数组")
        elif sid in req:
            bad.append("requires 不能写自己")
    else:
        for k in HIT_ONLY_KEYS:
            if k in spec:
                bad.append(f"post_merge 类信号不接受 {k!r}"
                           f"（它不产生命中，只在候选合并后追加自己的 id 或打标记）")
    for k in ("routable", "hidden_in_view", "merge_key", "marker"):
        if k in spec and not isinstance(spec[k], bool):
            bad.append(f"{k} 须为 true / false（现 {spec[k]!r}）")
    if spec.get("marker") and spec.get("routable", True):
        bad.append("marker 信号不参与路由，routable 须写 false")
    return bad


def load_signals(sig_dir: Optional[Path] = None) -> Registry:
    """扫描 signals 目录，返回 Registry。单个插件坏了不拖垮其余——错误逐条记在 registry.errors。"""
    root = Path(sig_dir) if sig_dir else default_signal_dir()
    signals: Dict[str, Signal] = {}
    errs: List[str] = []
    broken: set = set()
    if not root.is_dir():
        return Registry({}, [f"信号注册表目录不存在：{root}"], broken)
    for path in sorted(root.glob("*.py")):
        if path.name.startswith("_"):
            continue  # _ 开头的是注册表自己的辅助文件，不是信号
        stem = path.stem
        try:
            mod = _import(path)
        except Exception as e:  # noqa: BLE001 —— 插件里的任何错误都要变成可读的错误行
            errs.append(f"信号插件 {path.name}：加载失败——{traceback.format_exc().strip().splitlines()[-1]}")
            broken.add(stem)
            continue
        spec = getattr(mod, "SPEC", None)
        detect = getattr(mod, "detect", None)
        if not callable(detect):
            errs.append(f"信号插件 {path.name}：缺 detect 函数（按 kind 约定入参，命中则 yield）")
            broken.add(stem)
            continue
        bad = _validate(stem, spec)
        if bad:
            errs += [f"信号插件 {path.name}：{m}" for m in bad]
            broken.add(stem)
            continue
        s = dict(spec)
        signals[s["id"]] = Signal(
            id=s["id"], name=s["name"], kind=s["kind"], source=s.get("source", ""),
            strength=s.get("strength"), requires=tuple(s.get("requires") or ()),
            routable=s.get("routable", True), hidden_in_view=s.get("hidden_in_view", False),
            merge_key=s.get("merge_key", True), marker=s.get("marker", False),
            doc=_first_paragraph(mod.__doc__), path=path.name, detect=detect)
    # requires 指向的信号必须存在
    for sid, s in sorted(signals.items()):
        for dep in s.requires:
            if dep not in signals:
                errs.append(f"信号插件 {s.path}：requires 了未注册的信号 {dep!r}"
                            f"——它可能已被删除；改这里的 requires，或把那个插件文件加回来")
    reg = Registry(signals, errs, broken)
    # 真成环：解不开顺序、且 requires 全部指向已注册信号（指向未注册信号的上面已逐条报过）
    cyc = [i for i in reg.stuck if all(d in signals for d in signals[i].requires)]
    if cyc:
        errs.append(f"信号插件的 requires 成环：{'、'.join(cyc)} ——依赖只能是单向的")
    return reg


def ready_signals(sig_dir: Optional[Path] = None) -> Registry:
    """给引擎用：注册表有错就直接终止，并把错误逐条打出来（不能带着坏掉的信号库继续扫描）。"""
    reg = load_signals(sig_dir)
    if reg.errors:
        raise SystemExit("信号注册表有错，规则引擎不能运行：\n  - " + "\n  - ".join(reg.errors)
                         + "\n修好后再跑；用 python3 scripts/validate_fault_modes.py 可以单独看这些错误。")
    return reg


# ---------------------------------------------------------------- 运行
class ScanContext:
    def __init__(self, events: List[Dict[str, Any]], goal: str):
        self.events = events
        self.goal = goal
        self.by_step = {e["step_index"]: e for e in events}
        self.hits: Dict[str, List[Hit]] = {}


class PluginCtx:
    """插件在 detect 里拿到的 ctx。约束由 kind 决定，越界直接报错，不静默给空结果。"""

    def __init__(self, scan: ScanContext, sig: Signal):
        self._scan, self._sig = scan, sig
        self._wide = sig.kind in ("context", "trace")

    def _need_wide(self, what: str) -> None:
        if not self._wide:
            raise ValueError(
                f"{self._sig.id}（kind=event）不能读{what}：event 类信号只能看当前这一条事件；"
                f"要读前后步骤把 kind 改成 context，要读整条轨迹改成 trace")

    @property
    def events(self) -> List[Dict[str, Any]]:
        self._need_wide("全部事件")
        return self._scan.events

    @property
    def goal(self) -> str:
        self._need_wide("任务目标")
        return self._scan.goal

    def event_at(self, step: int) -> Optional[Dict[str, Any]]:
        self._need_wide("前后步骤")
        return self._scan.by_step.get(step)

    def text_of(self, e: Dict[str, Any]) -> str:
        return text_of(e)

    def norm_cmd(self, s: str) -> str:
        return norm_cmd(s)

    def quote_for(self, e: Dict[str, Any], pattern: Optional[re.Pattern] = None) -> str:
        return quote_for(e, pattern)

    def hit(self, e: Dict[str, Any], strength: Optional[float] = None, quote: str = "") -> Hit:
        step = e.get("step_index") if isinstance(e, dict) else None
        if step not in self._scan.by_step:
            raise ValueError(f"{self._sig.id}: ctx.hit(e, …) 的 e 必须是这条轨迹里的事件（step_index={step!r} 不存在）")
        return {"step_index": step, "event_id": e.get("event_id"), "source": self._sig.source,
                "rules": [self._sig.id],
                "strength": float(self._sig.strength if strength is None else strength),
                "quote": str(quote)}

    def _dep(self, signal_id: str) -> None:
        self._need_wide("别的信号的命中")
        if signal_id not in self._sig.requires:
            raise ValueError(f"{self._sig.id}: 读 {signal_id!r} 的命中要先在 SPEC['requires'] 里声明"
                             f"——没声明的信号此时未必已经运行")

    def hits_of(self, signal_id: str) -> List[Hit]:
        self._dep(signal_id)
        return list(self._scan.hits.get(signal_id, []))

    def hit_at(self, signal_id: str, step_index: int) -> bool:
        self._dep(signal_id)
        return any(h["step_index"] == step_index for h in self._scan.hits.get(signal_id, []))


def scan(events: List[Dict[str, Any]], reg: Optional[Registry] = None, *, goal: str = "") -> List[Hit]:
    """运行全部产生命中的信号，返回合并前的原始命中。插件抛异常 = 终止并点名是哪个插件。"""
    if reg is None:
        reg = ready_signals()
    elif reg.errors:
        raise SystemExit("信号注册表有错，规则引擎不能运行：\n  - " + "\n  - ".join(reg.errors))
    sc = ScanContext(events, goal)
    raw: List[Hit] = []
    for sid in reg.order:
        sig = reg.signals[sid]
        ctx = PluginCtx(sc, sig)
        got: List[Hit] = []
        try:
            if sig.kind == "trace":
                got = [_as_hit(sig, h) for h in sig.detect(ctx)]
            else:
                for e in sc.events:
                    got.extend(_as_hit(sig, h) for h in sig.detect(e, ctx))
        except SystemExit:
            raise
        except Exception as e:  # noqa: BLE001
            raise SystemExit(f"信号插件 {sig.path}{_plugin_line(e, sig.path)} 运行出错："
                             f"{type(e).__name__}: {e}") from e
        sc.hits[sid] = got
        raw.extend(got)
    return raw


def _plugin_line(e: BaseException, fname: str) -> str:
    """异常栈里属于插件文件的那一帧 → ":行号"（定位到插件自己的代码）。"""
    tb = e.__traceback__
    while tb is not None:
        if Path(tb.tb_frame.f_code.co_filename).name == fname:
            return f":{tb.tb_lineno}"
        tb = tb.tb_next
    return ""


_HIT_KEYS = {"step_index", "event_id", "source", "rules", "strength", "quote"}


def _as_hit(sig: Signal, h: Any) -> Hit:
    """命中的形状由 ctx.hit 统一造：插件自己拼的 dict 缺字段，会在合并阶段才炸，不如在这里拦下。"""
    if (not isinstance(h, dict) or set(h) != _HIT_KEYS
            or h["rules"] != [sig.id] or h["source"] != sig.source):
        raise SystemExit(f"信号插件 {sig.path}：detect 只能 yield ctx.hit(...) 造出的命中（不能自己拼 dict）")
    return h


class MergeCtx:
    """post_merge 插件的 ctx：候选合并后才能看的整条轨迹。"""

    def __init__(self, events: List[Dict[str, Any]]):
        self.events = events
        self.by_step = {e["step_index"]: e for e in events}

    def event_of(self, cand: Hit) -> Dict[str, Any]:
        return self.by_step[cand["step_index"]]

    def text_of(self, e: Dict[str, Any]) -> str:
        return text_of(e)

    def norm_cmd(self, s: str) -> str:
        return norm_cmd(s)

    def quote_for(self, e: Dict[str, Any], pattern: Optional[re.Pattern] = None) -> str:
        return quote_for(e, pattern)


def init_markers(cand: Hit, reg: Registry) -> None:
    """标记位先落键（固定在 candidates 的 quote 之后、candidate_id 之前），值稍后由插件定。"""
    for mid in reg.marker_ids():
        cand[mid] = False


def apply_post_merge(cand: Hit, ctx: MergeCtx, reg: Registry) -> None:
    """对单个合并后的候选依次运行 post_merge 插件：普通插件追加自己的 id，marker 插件置标记。"""
    for sid in reg.post_order:
        sig = reg.signals[sid]
        try:
            got = list(sig.detect(cand, ctx))
        except SystemExit:
            raise
        except Exception as e:  # noqa: BLE001
            raise SystemExit(f"信号插件 {sig.path}{_plugin_line(e, sig.path)} 运行出错："
                             f"{type(e).__name__}: {e}") from e
        if sig.marker:
            cand[sid] = bool(got)
        elif got:
            extra = {str(x) for x in got} - {sid}
            if extra:
                raise SystemExit(f"信号插件 {sig.path}：post_merge 插件只能追加自己的 id（多出了 {sorted(extra)}）"
                                 f"——一个信号一个插件")
            cand["rules"] = sorted(set(cand["rules"]) | {sid})
