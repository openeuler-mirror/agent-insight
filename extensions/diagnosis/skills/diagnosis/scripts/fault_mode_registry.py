#!/usr/bin/env python3
"""fault_mode_registry — 故障模式（fm）模块库的自动发现、解析、渲染与校验。

模式库 = `references/fault-modes/<category>/<subcategory>/<fm_id>.toml`，每个模式一个文件（schema fm/3）。
**新增模式只需加文件，不改脚本。** 文件系统即注册表：
  - id          = 文件名（去扩展名）
  - subcategory = 目录名；category = 上一级目录名（须与 SUBCATEGORY_ORDER 的登记一致）
  - 信号词表    = scripts/signals/ 里已注册的信号（signal_engine.py）；模式里的 `signals` 只能取其中可路由的 id
  - 自定义节点  = 模式的 `[timeline]` 与 `[[timeline.nodes]]`，限定节点类别、必填和展示顺序

字段含义与写法见 references/fault-modes/schema.md；设计依据见 fm-schema-proposal.md。
被 fault_modes.py / verify_output.py 共用（单一真相来源）。
"""

from __future__ import annotations

import json
import re
import sys
import tomllib
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

# 子类登记：新增子类只需在此加一行（key = 目录名 / fm_id 前缀）。一行定义四件事：
#   category  归属大类       order  展示顺序（list / brief 的输出次序）
#   chain     因果链位次：外部类故障源彼此平行，同为 0；内部类按处理链 感知1→判断2→规划3→执行4
#   cn        子类中文名
# 模式文件里不写这四项——它们由模式所在的目录决定。


class Subcategory(NamedTuple):
    category: str
    order: int
    chain: int
    cn: str


SUBCATEGORY_ORDER: Dict[str, Subcategory] = {
    "mem":   Subcategory("external", 0, 0, "记忆"),
    "tool":  Subcategory("external", 1, 0, "工具"),
    "input": Subcategory("external", 2, 0, "输入"),
    "ctx":   Subcategory("external", 3, 0, "上下文"),
    "sense": Subcategory("internal", 4, 1, "感知"),
    "judge": Subcategory("internal", 5, 2, "判断"),
    "plan":  Subcategory("internal", 6, 3, "规划"),
    "exec":  Subcategory("internal", 7, 4, "执行"),
}

CATEGORY_CN = {"external": "外部类", "internal": "内部类"}

FAULT_DIMENSIONS = json.loads(
    (Path(__file__).resolve().parent.parent / "assets" / "fault-dimensions.json").read_text(encoding="utf-8")
)
DIMENSIONS_BY_SUBCATEGORY = {
    sub: (key, dimension["label"])
    for key, dimension in FAULT_DIMENSIONS.items()
    for sub in dimension["subcategories"]
}


SCHEMA = "fm/3"
_FM_ID_RE = re.compile(r"^([a-z][a-z_]*\.[a-z][a-z_]*)$")

SILENT_FAULT_CN = {"always": "总是静默", "never": "必带报错", "either": "静默或报错"}
SILENT_FAULT_SHORT = {"always": "总是", "never": "从不", "either": "皆有"}
# 对 [S4] 确认的含义（show 输出用）
SILENT_FAULT_RULE = {
    "always": "不能用「节点没报错」否定，走两级独立证据",
    "never": "节点没有报错即可否定",
    "either": "没报错不足以否定；报错是有效线索",
}

# ---- schema fm/3 的键集 ----
TOP_KEYS = ("schema", "name", "silent_fault", "signals", "definition", "observes")
TABLE_KEYS = ("diagnosis", "bounds", "level", "timeline")
DEVELOPMENT_ROLES = {
    "manifestation": "故障现象", "trigger": "触发条件",
    "direct_cause": "直接原因", "root_cause": "根本原因",
}
REQUIRED_DIAGNOSIS_ROLES = {"manifestation", "root_cause"}
DIAGNOSIS_KEYS = ("method", *DEVELOPMENT_ROLES)
CAUSE_KEYS = ("desc", "example")
BOUNDS_KEYS = ("fm", "distinguish", "note")
LEVEL_KEYS = ("high", "medium", "low")
TIMELINE_NODE_KEYS = {"id", "category", "label", "description", "required"}
TIMELINE_BUILTINS = {"root_cause": "根本原因", "progression": "发展节点", "manifestation": "故障现象"}

# 词表外逃生通道：库里没有匹配模式时，允许用 custom.<短名> 作为 fm_type（合法条目）。
CUSTOM_PREFIX = "custom."


def is_custom(fm_id: str) -> bool:
    """是否是词表外的自定义模式（custom.<名称>）。"""
    return str(fm_id).startswith(CUSTOM_PREFIX) and len(str(fm_id)) > len(CUSTOM_PREFIX)


def is_legal_type(fm_id: str, known: set | None = None) -> bool:
    """合法 fm_type = 词表内，或 custom.<名称> 形态的词表外模式。"""
    fid = str(fm_id or "")
    if known and fid in known:
        return True
    return is_custom(fid)


def default_fm_dir() -> Path:
    """默认模式库目录：本脚本上级的 references/fault-modes/。"""
    return Path(__file__).resolve().parent.parent / "references" / "fault-modes"


# ---------------------------------------------------------------- 信号注册表
def signal_registry():
    """信号注册表（scripts/signals/*.py，见 signal_engine.py）：模式里 signals 的合法性以它为准。

    导入失败返回 None——由调用方报错，不静默当成空词表。
    """
    try:
        if str(Path(__file__).resolve().parent) not in sys.path:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
        import signal_engine  # noqa: WPS433（同目录脚本，运行时导入）

        return signal_engine.load_signals()
    except Exception:
        return None


def signal_vocab() -> Optional[Dict[str, str]]:
    """信号词表 {id: 中文名} = 已注册的信号，按引擎运行顺序（含不参与路由的标记信号）。注册表读不到返回 None。"""
    reg = signal_registry()
    return reg.vocab() if reg else None


def parse_signals(text: str) -> List[str]:
    """'sig:completion_claim+claim_after_failure' → ['completion_claim', 'claim_after_failure']。

    兼容节点视图里的写法（`sig:` 前缀、`+` 连接），也接受逗号 / 空白分隔的多个 id。
    """
    t = str(text or "").strip()
    if t.lower().startswith("sig:"):
        t = t[4:]
    return [x for x in re.split(r"[+,，\s]+", t) if x]


# ---------------------------------------------------------------- 读取
def _as_str_list(v: Any) -> List[str]:
    if isinstance(v, str):
        return [v] if v.strip() else []
    if isinstance(v, list):
        return [str(x) for x in v]
    return []


def load_patterns(fm_dir: Optional[Path] = None) -> Dict[str, Dict[str, Any]]:
    """扫描模式库，返回 {fm_id: pattern}。文件系统即注册表。

    解析失败或 id 形状非法的文件会被跳过——`check` 负责把它们逐个报出来。
    """
    root = Path(fm_dir) if fm_dir else default_fm_dir()
    out: Dict[str, Dict[str, Any]] = {}
    if not root.exists():
        return out
    skill_root = Path(__file__).resolve().parent.parent
    for path in sorted(root.rglob("*.toml")):
        if path.name.startswith("_") or path.parent == root:
            continue  # 库级文件
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
        except tomllib.TOMLDecodeError:
            continue
        fid = path.stem
        if not _FM_ID_RE.match(fid):
            continue
        sub = fid.split(".")[0]
        reg = SUBCATEGORY_ORDER.get(sub)
        cat, order, chain, sub_cn = reg or (path.parent.parent.name, 99, 99, sub)
        diag = data.get("diagnosis") if isinstance(data.get("diagnosis"), dict) else {}
        try:
            rel = str(path.relative_to(skill_root))
        except ValueError:
            rel = str(path)
        out[fid] = {
            "id": fid,
            "name": str(data.get("name") or ""),
            "category": cat,
            "category_cn": CATEGORY_CN.get(cat, cat),
            "dimension": DIMENSIONS_BY_SUBCATEGORY.get(sub, ("other", "其他"))[0],
            "dimension_cn": DIMENSIONS_BY_SUBCATEGORY.get(sub, ("other", "其他"))[1],
            "subcategory": sub,
            "subcategory_cn": sub_cn,
            "order": order,
            "chain": chain,
            "silent_fault": str(data.get("silent_fault") or ""),
            "signals": _as_str_list(data.get("signals")),
            "definition": str(data.get("definition") or ""),
            "observes": _as_str_list(data.get("observes")),
            "diagnosis": {
                "method": str(diag.get("method") or ""),
                **{role: diag[role] for role in DEVELOPMENT_ROLES if isinstance(diag.get(role), dict)},
            },
            "bounds": [b for b in data.get("bounds") or [] if isinstance(b, dict)],
            "level": data.get("level") if isinstance(data.get("level"), dict) else {},
            "timeline": data.get("timeline") if isinstance(data.get("timeline"), dict) else {},
            "path": rel,
            "source": str(path),
        }
    return out


def fm_ids(fm_dir: Optional[Path] = None) -> set:
    """词表（供校验脚本比对）。"""
    return set(load_patterns(fm_dir))


def timeline_nodes(pattern: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {node["id"]: node for node in pattern.get("timeline", {}).get("nodes") or []
            if isinstance(node, dict) and _nonempty_str(node.get("id"))}


def timeline_order(pattern: Dict[str, Any]) -> List[str]:
    return pattern.get("timeline", {}).get("order", list(TIMELINE_BUILTINS))


def allows_unlocated_root(pattern: Dict[str, Any]) -> bool:
    return pattern.get("category") == "external"


def development_points(development: Dict[str, Any]) -> List[Dict[str, Any]]:
    roles = [{"kind": role, **development[role]} for role in DEVELOPMENT_ROLES if development.get(role)]
    return sorted(roles + development.get("additional_points", []), key=lambda point: point["step_index"])


def timeline_definition_errors(timeline: Any) -> List[str]:
    if not isinstance(timeline, dict) or set(timeline) - {"order", "nodes"}:
        return ["[timeline] 只允许 order 和 nodes"]
    nodes = timeline.get("nodes", [])
    if not isinstance(nodes, list):
        return ["[[timeline.nodes]] 须为表数组"]
    errors = []
    ids = set()
    for node in nodes:
        if not isinstance(node, dict) or set(node) - TIMELINE_NODE_KEYS:
            errors.append("时间线自定义节点只允许 id、category、label、description、required")
            continue
        node_id = node.get("id")
        if not isinstance(node_id, str) or not re.fullmatch(r"[a-z][a-z0-9_]*", node_id):
            errors.append("时间线自定义节点 id 须为小写标识符")
            continue
        if node_id in DEVELOPMENT_ROLES or node_id in TIMELINE_BUILTINS or node_id in ids:
            errors.append(f"时间线节点 {node_id!r} 重复或为内置节点")
        ids.add(node_id)
        for key in ("category", "description"):
            if not _nonempty_str(node.get(key)):
                errors.append(f"时间线节点 {node_id!r} 缺 {key}")
        if "label" in node and not _nonempty_str(node["label"]):
            errors.append(f"时间线节点 {node_id!r} 的 label 须为非空字符串")
        if "required" in node and type(node["required"]) is not bool:
            errors.append(f"时间线节点 {node_id!r} 的 required 须为布尔值")
    order = timeline.get("order")
    if order is None and not nodes:
        return errors
    if not isinstance(order, list) or not all(isinstance(key, str) for key in order) or len(set(order)) != len(order):
        return errors + ["[timeline].order 须为无重复的节点 ID 数组，自定义节点须显式指定顺序"]
    if set(order) - (set(TIMELINE_BUILTINS) | ids) or not (ids | {"root_cause", "manifestation"}) <= set(order):
        return errors + ["[timeline].order 须包含根因、显现及所有自定义节点，只能引用已定义节点"]
    if order[-1] != "manifestation" or ("progression" in order and order.index("progression") < order.index("root_cause")):
        errors.append("发展节点须在根因之后，问题显现须为最后一个节点")
    return errors


def _by_chain(pats: Dict[str, Dict[str, Any]], ids) -> List[Dict[str, Any]]:
    """按链序排序（上游感知优先），同序按 id。"""
    return sorted((pats[i] for i in ids if i in pats), key=lambda p: (p["chain"], p["order"], p["id"]))


def routing(fm_dir: Optional[Path] = None) -> List[Tuple[str, List[str]]]:
    """路由表：信号 id → 接收它的模式[]（精确匹配 `signals`）。词表里的信号全部列出，没人接的为空列表。"""
    pats = load_patterns(fm_dir)
    vocab = signal_vocab() or {}
    table: Dict[str, List[str]] = {}
    for p in pats.values():
        for s in p["signals"]:
            table.setdefault(s, []).append(p["id"])
    return [(sig, [p["id"] for p in _by_chain(pats, table.get(sig, []))])
            for sig in list(vocab) + sorted(set(table) - set(vocab))]


def lookup(fm_dir: Optional[Path] = None, signal: str = "") -> List[Dict[str, Any]]:
    """按信号 id 反查接收它的模式（精确匹配，可给多个 id）。"""
    want = set(parse_signals(signal))
    if not want:
        return []
    pats = load_patterns(fm_dir)
    return _by_chain(pats, [fid for fid, p in pats.items() if want & set(p["signals"])])


# ---------------------------------------------------------------- 渲染
def _block(title: str, body: str) -> str:
    return f"{title}：\n{body.strip()}" if "\n" in body.strip() else f"{title}：{body.strip()}"


def render(p: Dict[str, Any]) -> str:
    """`fault_modes.py show` 的固定版式，包括报告时间线和判定依据要求。"""
    out = [f"# {p['id']} · {p['name']}",
           f"归属：{p['category_cn']}({p['category']}) / {p['dimension_cn']}维度 / {p['subcategory_cn']}({p['subcategory']})"
           f" · 链序 {p['chain']}"
           f" · 静默故障：{SILENT_FAULT_CN.get(p['silent_fault'], p['silent_fault'] or '未填')}"
           f"（{SILENT_FAULT_RULE.get(p['silent_fault'], '')}）"]
    vocab = signal_vocab() or {}
    out.append("信号：" + ("、".join(f"{s}（{vocab.get(s, '?')}）" for s in p["signals"]) if p["signals"]
                           else "无（规则引擎没有信号直接指向它，只能靠强制扫描）"))
    out += ["", "## 定义", p["definition"].strip()]
    if p["observes"]:
        out += ["", "## 现象"] + [f"- {o}" for o in p["observes"]]
    dg = p["diagnosis"]
    out += ["", "## 诊断", _block("方法论", dg.get("method", ""))]
    for key, cn in DEVELOPMENT_ROLES.items():
        if c := dg.get(key):
            out += ["", _block(cn, str(c.get("desc") or ""))]
            if c.get("example"):
                out.append(f"示例：{str(c['example']).strip()}")
    if allows_unlocated_root(p):
        out += ["", "外部故障原始现象可核对、根因无法定位时，root_cause 可为 null。"]
    if p["bounds"]:
        out += ["", "## 分界"]
        for b in p["bounds"]:
            out.append(f"- {b.get('distinguish', '')} → {b.get('fm', '')}")
            if str(b.get("note") or "").strip():
                out.append(f"  {str(b['note']).strip()}")
    if p["level"]:
        out += ["", "## 定级"]
        for key, cn in (("high", "高"), ("medium", "中"), ("low", "低")):
            out.append(f"{cn}：{str(p['level'].get(key) or '').strip() or '用 rules.md 通用判据'}")
    order = timeline_order(p)
    out += ["", "## 发展过程（时间线）", "附加节点相对根因和显现的顺序：" + " → ".join(order)]
    for node in timeline_nodes(p).values():
        need = "必填" if node.get("required") is True else "可选"
        out.append(f"- {node['id']} · {node.get('label') or node['category']}（{node['category']}，{need}）：{node['description']}")
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- 校验
def _nonempty_str(v: Any) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def lint(fm_dir: Optional[Path] = None, only=None) -> Tuple[List[str], List[str]]:
    """完整性校验，返回（错误, 警告）。错误非空 = 校验失败。

    only：给一组 .toml 路径时只报这些文件的问题（起草单个模式时用）；
    跨文件检查（分界指向、孤儿信号）仍以整个模式库为上下文。
    """
    root = Path(fm_dir) if fm_dir else default_fm_dir()
    errs: List[str] = []
    warns: List[str] = []

    # ---- 信号注册表：模式里 signals 的合法性以它为准（哪个信号已注册 = scripts/signals/ 里有哪些插件）----
    reg = signal_registry()
    if reg is None:
        errs.append("信号注册表不可用：import signal_engine 失败（scripts/signal_engine.py）")
        vocab, broken, non_routable, routable = None, set(), set(), []
    else:
        errs += reg.errors
        vocab = reg.vocab()
        broken = reg.broken
        non_routable = {x.id for x in reg.signals.values() if not x.routable}
        routable = reg.routable_ids()

    def lib_files() -> List[Tuple[str, Path]]:
        out = []
        for path in sorted(root.rglob("*")):
            if not path.is_file() or path.name.startswith(".") or path.parent == root:
                continue  # schema.md / rules.md / README.md 等库级文件
            out.append((str(path.relative_to(root)), path))
        return out

    if only:
        report: Dict[str, Path] = {}
        for f in only:
            fp = Path(f)
            if not fp.is_file():
                errs.append(f"{fp}: 文件不存在")
                continue
            report[str(fp)] = fp
        # 指定的文件若就是库里的某个文件，它只作为被检查对象，不再重复充当上下文
        same = {fp.resolve() for fp in report.values()}
        context: Dict[str, Path] = {rel: fp for rel, fp in lib_files()
                                    if fp.resolve() not in same} if root.is_dir() else {}
    else:
        if not root.exists():
            return [f"模式库目录不存在：{root}"] + errs, warns
        report, context = dict(lib_files()), {}

    seen: Dict[str, str] = {}
    docs: Dict[str, Dict[str, Any]] = {}
    report_fids: set = set()

    def check_file(rel: str, path: Path, report: bool) -> None:
        """单个模式文件的检查。report=False 时只把它读进 docs / seen 当上下文（库内其他文件）。"""
        if path.suffix == ".md":
            if report:
                errs.append(f"{rel}: 模式库现用 .toml，这是旧格式模式文件（残留请删除）")
            return
        if path.suffix != ".toml" or path.name.startswith("_"):
            return
        fid = path.stem
        if not _FM_ID_RE.match(fid):
            if report:
                errs.append(f"{rel}: id 形状非法（须 xxx.yyy，只能小写字母和下划线，不能有数字、不能三段）: {fid!r}")
            return
        if fid in seen:
            if report:
                errs.append(f"{fid}: 重复定义（{seen[fid]} 与 {rel}）")
        seen[fid] = rel
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
        except tomllib.TOMLDecodeError as e:
            if report:
                errs.append(f"{rel}: TOML 解析失败（第 {getattr(e, 'lineno', '?')} 行）：{e}")
            return
        docs[fid] = data
        if report:
            report_fids.add(fid)

        def err(msg: str) -> None:
            if report:
                errs.append(f"{fid}: {msg}")

        # ---- 顶层字段 ----
        if data.get("schema") != SCHEMA:
            err(f"schema 须为 \"{SCHEMA}\"（现 {data.get('schema')!r}）")
        for k in TOP_KEYS:
            if k not in data:
                err(f"缺顶层字段 {k}")
        for k in sorted(set(data) - set(TABLE_KEYS)):
            if k not in TOP_KEYS:
                err(f"未知顶层字段 {k!r}（顶层只允许 {' / '.join(TOP_KEYS)} 与表 {' / '.join(TABLE_KEYS)}）")
        # TOML 不报错但会静默归错位置：顶层字段写在了某个 [表] 之后
        for tname in TABLE_KEYS:
            nodes = data.get(tname) if isinstance(data.get(tname), list) else [data.get(tname)]
            for node in nodes:
                if isinstance(node, dict):
                    for k in TOP_KEYS:
                        if k in node and not (tname == "bounds" and k == "name"):
                            err(f"顶层字段 {k} 写在了 [{tname}] 之后——TOML 会把它归进这个表；"
                                f"挪到文件开头的普通字段区")
        if not _nonempty_str(data.get("name")):
            err("name 为空——报告里的模式中文名就取它")
        elif not re.search(r"[㐀-鿿]", data["name"]):
            err("name 须包含中文")
        if data.get("silent_fault") not in SILENT_FAULT_CN:
            err(f"silent_fault 须为 always / never / either（现 {data.get('silent_fault')!r}）")
        sigs = data.get("signals")
        if not isinstance(sigs, list):
            err("signals 须为数组（没有信号就写 []）")
        else:
            for s in sigs:
                if not isinstance(s, str):
                    err(f"signals 元素须为字符串: {s!r}")
                elif s in broken:
                    err(f"signals 引用了加载失败的信号插件 {s!r}（见上面「信号插件」的错误行）")
                elif vocab is not None and s not in vocab:
                    avail = " / ".join(routable)
                    err(f"signals 含未注册的值 {s!r}——只能填 scripts/signals/ 里已注册的信号 id"
                        f"（清单：python3 scripts/fault_modes.py signals），中文描述属于 observes。可用：{avail}")
                elif s in non_routable:
                    err(f"signals 含不参与路由的信号 {s!r}——它是标记位，只出现在节点视图里，不能用来路由")
        if not _nonempty_str(data.get("definition")):
            err("definition 为空")
        obs = data.get("observes")
        if not isinstance(obs, list) or not obs:
            err("observes 须为非空数组（一条一个现象）")
        elif not all(_nonempty_str(o) for o in obs):
            err("observes 含空字符串")
        dup_obs = sorted(o for o, n in Counter(map(str, obs)).items() if n > 1) if isinstance(obs, list) else []
        for o in dup_obs:
            err(f"observes 重复：{o[:30]!r}")

        # ---- [diagnosis] ----
        dg = data.get("diagnosis")
        if not isinstance(dg, dict):
            err("缺 [diagnosis]（方法论 / 故障现象 / 根本原因）")
        else:
            for k in sorted(set(dg) - set(DIAGNOSIS_KEYS)):
                err(f"[diagnosis] 未知键 {k!r}（允许：{' / '.join(DIAGNOSIS_KEYS)}）")
            if not _nonempty_str(dg.get("method")):
                err("[diagnosis] 缺 method（方法论：查什么、怎么查）")
            for ck in DEVELOPMENT_ROLES:
                if ck not in dg and ck not in REQUIRED_DIAGNOSIS_ROLES:
                    continue
                c = dg.get(ck)
                if not isinstance(c, dict):
                    err(f"[diagnosis.{ck}] 须为表")
                    continue
                for k in sorted(set(c) - set(CAUSE_KEYS)):
                    err(f"[diagnosis.{ck}] 未知键 {k!r}（允许：desc / example）")
                if not _nonempty_str(c.get("desc")):
                    err(f"[diagnosis.{ck}] 缺 desc")
                if not _nonempty_str(c.get("example")):
                    if report:
                        warns.append(f"[diagnosis.{ck}] example 为空——show 会显示「待补」")
                elif not isinstance(c.get("example"), str):
                    err(f"[diagnosis.{ck}] example 须为字符串")

        # ---- [[bounds]] ----
        bnd = data.get("bounds", [])
        if not isinstance(bnd, list):
            err("[[bounds]] 须是表数组")
            bnd = []
        per_fm: Dict[str, int] = {}
        for b in bnd:
            if not isinstance(b, dict):
                err("[[bounds]] 元素须为表")
                continue
            for k in sorted(set(b) - set(BOUNDS_KEYS)):
                err(f"[[bounds]] 未知键 {k!r}（允许：fm / distinguish / note）")
            fm = str(b.get("fm") or "")
            if not _nonempty_str(b.get("distinguish")):
                err(f"[[bounds]] fm={fm!r} 缺 distinguish（一句话差异）")
            if "note" in b and not isinstance(b.get("note"), str):
                err(f"[[bounds]] fm={fm!r} 的 note 须为字符串")
            if fm:
                per_fm[fm] = per_fm.get(fm, 0) + 1
        for fm, n in per_fm.items():
            if n > 1:
                err(f"[[bounds]] 把 {fm} 列了 {n} 次——同一路径合并成一条，distinguish 用「；」分隔")

        # ---- [level] ----
        lv = data.get("level", {})
        if not isinstance(lv, dict):
            err("[level] 须为表")
            lv = {}
        else:
            for k in sorted(set(lv) - set(LEVEL_KEYS)):
                err(f"[level] 未知键 {k!r}（允许：high / medium / low）")
            if lv and not all(_nonempty_str(v) for v in lv.values()):
                err("[level] 含空判据")
            if lv and not (set(lv) & set(LEVEL_KEYS)):
                err("[level] 至少要有 high / medium / low 之一")

        for message in timeline_definition_errors(data.get("timeline", {})):
            err(message)

        # ---- 目录与子类登记 ----
        sub = fid.split(".")[0]
        subreg = SUBCATEGORY_ORDER.get(sub)
        if subreg is None:
            err(f"子类 {sub!r} 未登记——新子类要在 scripts/fault_mode_registry.py 的 SUBCATEGORY_ORDER 加一行")
        elif path.parent.name != sub or path.parent.parent.name != subreg.category:
            msg = f"{sub!r} 的模式应放在 {subreg.category}/{sub}/（现 {rel}）"
            if report and only and not _inside(path, root):
                # 只查指定文件：库外起草的文件内容可以是对的，位置是装进库时的事
                warns.append(f"{fid}: 文件不在模式库目录——装进库时放到 {subreg.category}/{sub}/（现 {rel}）")
            else:
                err(f"目录与子类不符——{msg}")

    for rel, path in context.items():
        check_file(rel, path, report=False)
    for rel, path in report.items():
        check_file(rel, path, report=True)

    # ---- 跨文件：分界指向、单边引用、孤儿信号 ----
    for fid, data in docs.items():
        if only and fid not in report_fids:
            continue  # 只查指定文件时，库里其他文件自身的分界问题不在本次范围
        for b in data.get("bounds") or []:
            if not isinstance(b, dict):
                continue
            fm = str(b.get("fm") or "")
            if fm == fid:
                errs.append(f"{fid}: [[bounds]] 指向自己——与本模式自身的区分写进 definition 或 method")
            elif fm not in docs:
                errs.append(f"{fid}: [[bounds]] 指向不存在的模式 {fm!r}")
    pairs = {(fid, str(b.get("fm"))) for fid, d in docs.items()
             for b in d.get("bounds") or [] if isinstance(b, dict)}
    one_sided = sorted((a, b) for a, b in pairs if (b, a) not in pairs and b in docs)
    for a, b in one_sided:
        if only and a not in report_fids:
            continue
        warns.append(f"{a} 把 {b} 列为分界，{b} 没有回指 {a}（单边引用，共 {len(one_sided)} 对）")
    if reg is not None:
        got: set = set()
        for d in docs.values():
            got |= set(d.get("signals") or []) if isinstance(d.get("signals"), list) else set()
        for s in routable:
            if s not in got:
                errs.append(f"孤儿信号 {s!r}：规则引擎会产出它，但没有任何模式的 signals 接住"
                            f"——至少给一个模式加上（python3 scripts/fault_modes.py signals 可查谁接了谁）")
    return errs, warns


def check(fm_dir: Optional[Path] = None) -> List[str]:
    """完整性校验：返回错误列表（空 = 全通过）。警告见 lint()。"""
    return lint(fm_dir)[0]
