#!/usr/bin/env python3
"""fault_modes.py — 故障模式库的查询与维护入口（供 agent 与 subagent 调用）。

模式库 = `references/fault-modes/<category>/<subcategory>/<fm_id>.toml`，文件系统即注册表：
新增模式只需加一个文件，无需改脚本。字段含义见 references/fault-modes/schema.md。

命令：
  list                    三级分类总览（大类 → 维度 → 子类 → 模式）；[静默故障] = 总是静默，[可静默] = 静默或报错
  brief [--sub X] [--cat Y]
                          紧凑清单（id + 中文名 + 静默 + 信号数 + 文件路径），用于分诊
  show <fm_id> [--json]   单个模式的完整定义（定义 / 现象 / 诊断 / 分界 / 定级 / 时间线节点与判定依据）——[S4] 用这个
  routing [--signal S]    信号 → 模式 路由表；--signal 按信号 id 精确反查（多个用 + 连接）
  signals [--doc]         信号清单：id / 中文名 / 类别 / 强度 / 接住它的模式（信号定义在 scripts/signals/）
  check                   等价于 validate_fault_modes.py（整库）：字段 / 信号是否已注册 / 分界指向 / 目录；单边分界只警告
  rules                   通用规则（level / origin / constraint / 双路 / 取舍 / 验收纪律）
  suggest --output F      从 output.json 里列出本次用到的词表外模式（custom.*），供沉淀为新模式

用法示例：
  python3 scripts/fault_modes.py list
  python3 scripts/fault_modes.py brief --cat internal --sub judge
  python3 scripts/fault_modes.py routing --signal completion_claim
  python3 scripts/fault_modes.py signals --doc
  python3 scripts/fault_modes.py show judge.causal_error
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import validate_fault_modes
import fault_mode_registry


def cmd_list(fm_dir: Path, as_json: bool = False) -> int:
    pats = fault_mode_registry.load_patterns(fm_dir)
    if not pats:
        print("模式库为空或未找到", fm_dir, file=sys.stderr)
        return 2
    if as_json:
        print(json.dumps({fid: pattern["name"] for fid, pattern in pats.items()}, ensure_ascii=False))
        return 0
    for cat in ("external", "internal"):
        rows = [p for p in pats.values() if p["category"] == cat]
        if not rows:
            continue
        print(f"\n## {fault_mode_registry.CATEGORY_CN[cat]}（{cat}）  {len(rows)} 个模式")
        for dimension_id, dimension in fault_mode_registry.FAULT_DIMENSIONS.items():
            members = [p for p in rows if p["dimension"] == dimension_id]
            if not members:
                continue
            print(f"  {dimension['label']}维度  {len(members)} 个模式")
            for sub in dimension["subcategories"]:
                items = sorted((p for p in members if p["subcategory"] == sub), key=lambda p: p["id"])
                if not items:
                    continue
                print(f"    {items[0]['subcategory_cn']:<6s} {sub:<6s}  {len(items)} 个")
                for p in items:
                    mark = {"always": " [静默故障]", "either": " [可静默]"}.get(p["silent_fault"], "")
                    print(f"      {p['id']:<26s} {p['name']}{mark}")
    print(f"\n合计 {len(pats)} 个模式。明细：fault_modes.py brief --sub <子类> | 定义：fault_modes.py show <id>")
    return 0


def pad(s: str, width: int) -> str:
    """按显示宽度补空格（中文算 2 列），否则列对不齐。"""
    w = sum(2 if ord(c) > 0x2E7F else 1 for c in s)
    return s + " " * max(0, width - w)


def cmd_brief(fm_dir: Path, cat: str | None, sub: str | None) -> int:
    pats = fault_mode_registry.load_patterns(fm_dir)
    rows = [p for p in pats.values()
            if (not cat or p["category"] == cat) and (not sub or p["subcategory"] == sub)]
    if not rows:
        print("无匹配模式", file=sys.stderr)
        return 2
    rows.sort(key=lambda p: (p["order"], p["id"]))
    print(pad("fm_id", 26) + pad("中文名", 22) + pad("静默", 6) + pad("信号", 5) + "文件")
    for p in rows:
        print(pad(p["id"], 26) + pad(p["name"], 22)
              + pad(fault_mode_registry.SILENT_FAULT_SHORT.get(p["silent_fault"], "?"), 6) + pad(str(len(p["signals"])), 5)
              + p["path"])
    print(f"\n{len(rows)} 个模式。静默：总是 = 这类故障不带节点级报错（走两级独立证据）；皆有 = 静默或报错都有；"
          f"从不 = 必带报错。\n取定义：fault_modes.py show <id>")
    return 0


def cmd_show(fm_dir: Path, fm_id: str, as_json: bool) -> int:
    pats = fault_mode_registry.load_patterns(fm_dir)
    p = pats.get(fm_id)
    if not p:
        near = [k for k in pats if fm_id.split(".")[0] in k]
        print(f"未找到模式 {fm_id}", file=sys.stderr)
        if near:
            print("相近：" + ", ".join(sorted(near)), file=sys.stderr)
        return 2
    if as_json:
        print(json.dumps(p, ensure_ascii=False, indent=2))
    else:
        print(fault_mode_registry.render(p), end="")
    return 0


def cmd_routing(fm_dir: Path, signal: str | None) -> int:
    pats = fault_mode_registry.load_patterns(fm_dir)
    vocab = fault_mode_registry.signal_vocab() or {}
    reg = fault_mode_registry.signal_registry()
    table = fault_mode_registry.routing(fm_dir)
    if signal:
        want = fault_mode_registry.parse_signals(signal)
        unknown = [s for s in want if vocab and s not in vocab]
        if unknown:
            print(f"信号 id {unknown} 不在词表里——signals 只认规则引擎产出的英文 id，中文描述不能用来路由。\n"
                  f"词表：{' / '.join(vocab)}", file=sys.stderr)
            return 2
        marks = [s for s in want if reg and s in reg.non_routable_ids()]
        if marks:
            print(f"{marks} 是标记信号，不参与路由（只出现在节点视图里，用于排除已恢复的候选）。", file=sys.stderr)
            return 2
        hits = fault_mode_registry.lookup(fm_dir, signal)
        if not hits:
            print(f"信号 {want} 没有任何模式的 signals 接住——请看完整路由表后人工挑选：\n", file=sys.stderr)
        else:
            print(f"信号 {'+'.join(want)} 命中 {len(hits)} 个模式（按链序）：")
            for p in hits:
                print(f"  {p['id']:<26s} {p['name']}  ·  {p['path']}")
            return 0
    print(pad("信号 id", 36) + pad("中文名", 18) + "需评估的模式（按链序）")
    non_routable = set(reg.non_routable_ids()) if reg else set()
    for sig, ids in table:
        tail = "（标记信号，不参与路由）" if sig in non_routable else (", ".join(ids) or "（无人接住）")
        print(pad(sig, 36) + pad(vocab.get(sig, "?"), 18) + tail)
    print(f"\n{len(table)} 条路由 / {len(pats)} 个模式。反查：fault_modes.py routing --signal <信号 id>")
    return 0 if signal is None else 2


def cmd_check(fm_dir: Path, all_warnings: bool = False) -> int:
    """与 validate_fault_modes.py 是同一份实现；要只查某几个文件，直接用 validate_fault_modes.py <文件…>。"""
    return validate_fault_modes.run_check(fm_dir, None, all_warnings)


def cmd_signals(fm_dir: Path, with_doc: bool = False, as_json: bool = False) -> int:
    """已注册的信号清单。词表就是这张表——加一个文件多一行，删一个文件少一行。"""
    import signal_engine  # 同目录脚本，运行时导入

    reg = signal_engine.load_signals()
    if reg.errors:
        print("信号注册表有错：", file=sys.stderr)
        for e in reg.errors:
            print("  ✗ " + e, file=sys.stderr)
        return 1
    if as_json:
        print(json.dumps(reg.vocab(), ensure_ascii=False))
        return 0
    pats = fault_mode_registry.load_patterns(fm_dir)
    print(pad("信号 id", 34) + pad("中文名", 20) + pad("类别", 11) + pad("来源", 11) + pad("强度", 6)
          + "接住它的模式（按链序）")
    for sig in reg.ordered():
        who = [fid for fid, p in pats.items() if sig.id in p["signals"]]
        if not sig.routable:
            tail = "（标记信号，不参与路由）"
        else:
            ids = [p["id"] for p in fault_mode_registry._by_chain(pats, who)]
            tail = ", ".join(ids) or "（无人接住）"
        print(pad(sig.id, 36) + pad(sig.name, 20) + pad(sig.kind, 11) + pad(sig.source or "—", 11)
              + pad(f"{sig.strength:.2f}" if sig.strength is not None else "—", 6) + tail)
        if with_doc:
            deps = f"；requires {'/'.join(sig.requires)}" if sig.requires else ""
            print(f"      {sig.doc}{deps}  [{sig.path}]")
    n_r = len(reg.routable_ids())
    print(f"\n共 {len(reg.ordered())} 个信号（{n_r} 个可路由），来自 scripts/signals/*.py。"
          f"新增或删除信号只动那个文件，再跑 validate_fault_modes.py。写法见 references/signals.md")
    return 0


def cmd_suggest(fm_dir: Path, output: Path) -> int:
    """列出 output.json 里用到的 custom.* 模式——这些是新增模式的候选。"""
    known = set(fault_mode_registry.load_patterns(fm_dir))
    try:
        out = json.loads(output.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"读不了 {output}: {e}", file=sys.stderr)
        return 2
    found: dict[str, list[str]] = {}
    for item in out if isinstance(out, list) else []:
        for fm in item.get("fm_list") or []:
            ft = str(fm.get("fm_type") or "")
            if fault_mode_registry.is_custom(ft):
                found.setdefault(ft, []).append(str(fm.get("note") or "")[:60])
    if not found:
        print("本次没有使用词表外模式。")
        return 0
    print(f"本次用到 {len(found)} 个词表外模式（建议沉淀为正式模式）：")
    for ft, notes in sorted(found.items()):
        print(f"\n  {ft}  ({len(notes)} 条)")
        for n in notes[:3]:
            print(f"    - {n}")
    print("\n沉淀方法见 references/fault-modes/schema.md 的「新增一个模式」。")
    return 0


def cmd_rules(fm_dir: Path) -> int:
    """输出通用规则文件（level / origin / constraint / 双路检索 / 取舍 / 验收纪律）。"""
    p = fm_dir / "rules.md"
    if not p.exists():
        print(f"未找到 {p}", file=sys.stderr)
        return 2
    print(p.read_text(encoding="utf-8"))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fm-dir", help="模式库目录（默认 references/fault-modes/）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    pl = sub.add_parser("list", help="三级分类总览")
    pl.add_argument("--json", action="store_true", help="输出模式 ID 到中文名称的映射")
    pb = sub.add_parser("brief", help="紧凑清单")
    pb.add_argument("--cat", choices=("external", "internal"))
    pb.add_argument("--sub", help="子类（mem/tool/input/ctx/sense/judge/plan/exec）")
    ps = sub.add_parser("show", help="单模式完整定义")
    ps.add_argument("fm_id")
    ps.add_argument("--json", action="store_true", help="输出解析后的 JSON")
    pr = sub.add_parser("routing", help="信号 → 模式")
    pr.add_argument("--signal", help="按信号 id 精确反查（多个用 + 连接）")
    pc = sub.add_parser("check", help="完整性校验（等价于 validate_fault_modes.py）")
    pc.add_argument("--all-warnings", action="store_true", help="逐条列出单边分界警告")
    pgx = sub.add_parser("signals", help="已注册的信号清单")
    pgx.add_argument("--doc", action="store_true", help="每个信号附一句定义与插件文件")
    pgx.add_argument("--json", action="store_true", help="输出信号 ID 到名称的 JSON 映射")
    sub.add_parser("rules", help="通用规则（level/origin/constraint/双路/取舍）")
    pg = sub.add_parser("suggest", help="列出 output.json 里的词表外模式 custom.*")
    pg.add_argument("--output", required=True)

    args = ap.parse_args()
    fm_dir = Path(args.fm_dir) if args.fm_dir else fault_mode_registry.default_fm_dir()

    if args.cmd == "list":
        return cmd_list(fm_dir, args.json)
    if args.cmd == "brief":
        return cmd_brief(fm_dir, args.cat, args.sub)
    if args.cmd == "show":
        return cmd_show(fm_dir, args.fm_id, args.json)
    if args.cmd == "routing":
        return cmd_routing(fm_dir, args.signal)
    if args.cmd == "check":
        return cmd_check(fm_dir, args.all_warnings)
    if args.cmd == "signals":
        return cmd_signals(fm_dir, args.doc, args.json)
    if args.cmd == "rules":
        return cmd_rules(fm_dir)
    if args.cmd == "suggest":
        return cmd_suggest(fm_dir, Path(args.output))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
