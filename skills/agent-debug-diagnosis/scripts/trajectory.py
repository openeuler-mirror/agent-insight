#!/usr/bin/env python3
"""统一轨迹节点视图 CLI（agent-debug-diagnosis）。

四段字段（journal 型轨迹自动归位；input 冗余上下文折叠）：
  thought      模型思考
  text         思考后输出的正文结论（可为 null）
  tool_call    工具调用 {tool, command}
  tool_result  工具结果 {output, exit_code}
  error        报错布尔（status=failure 或 error 非空）
  signals      识别状态列表（scan 引擎产出，见下）

信号（signals）：一个信号一个插件文件 scripts/signals/<信号 id>.py，文件系统即注册表——
加信号 = 加文件，删信号 = 删文件；本文件不含任何信号的检测逻辑，只负责发现并运行插件。
  清单   python3 scripts/fault_modes.py signals      （id / 中文名 / 类别 / 接住它的模式；--doc 看每个信号的定义）
  写法   references/signals.md
  校验   python3 scripts/validate_fault_modes.py        （模式文件引用的信号 id 是否已注册、有没有孤儿信号）
节点视图里 status_or_error 不占 sig: 位，由 error 标志表达（error=true 即该信号）。

层级（--level，主视图用 1）：
  0 = 工具报错节点（error=true 或 masked_failure）
  1 = L0 ∪ 模型结论输出节点（text 非空）∪ 用户/外部输入节点 ∪ 有信号节点
  2 = 全部节点

模式（--mode）：
  summary = thought / tool_result 超长截断（omitted 记录省略量）——默认
  full    = 四段全量
  展开单节点：node --index N（默认 full，不受 --mode 影响）

节点选择表达式（select / range）：
  "41,45"  两个节点；"41-45" 区间；"41,45,50-60" 混合
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

import signal_engine  # noqa: E402（同目录脚本，运行时导入）
from signal_engine import norm_cmd  # noqa: E402

USER_AGENTS = {"user", "human", "operator"}
# 只用于视图：从 journal 型输出里取 exit_code。信号检测（如 masked_failure 认非零退出）各在自己的插件文件里。
EXIT_HINT = re.compile(r"(?:exit:|EXIT_CODE=|exit code[:=])\s*([1-9]\d*)", re.I)


def load(path: str) -> Dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if "events" not in data:
        raise SystemExit("输入不是归一化 trajectory.json（缺少 events）。")
    return data


# ---------------- 规则引擎：信号插件（scripts/signals/）→ 候选 ----------------
def scan_rules(events: List[Dict[str, Any]], *, goal: str = "") -> List[Dict[str, Any]]:
    """产出原始信号命中（合并同一步之前）。检测逻辑都在 scripts/signals/<信号 id>.py。"""
    return signal_engine.scan(events, signal_engine.load_signals(), goal=goal)


def scan_v1_candidates(events: List[Dict[str, Any]], raw_hits=None, *, goal: str = "") -> List[Dict[str, Any]]:
    """candidates.v1 兼容格式（含 cluster/rank/recovered）。"""
    reg = signal_engine.load_signals()
    raw = signal_engine.scan(events, reg, goal=goal) if raw_hits is None else raw_hits
    non_merge = reg.non_merge_keys()
    merged: Dict[int, Dict[str, Any]] = {}
    for c in raw:
        s = c["step_index"]
        if s not in merged:
            merged[s] = {"step_index": s, "event_id": c["event_id"], "source": c["source"],
                         "rules": [], "strength": 0.0, "quote": c["quote"]}
        m = merged[s]
        m["rules"] = sorted(set(m["rules"]) | set(c["rules"]))
        m["strength"] = max(m["strength"], c["strength"])
        if c["source"] == "hard_error":
            m["source"] = "hard_error"
        if not m["quote"] or len(c["quote"]) > len(m["quote"]):
            m["quote"] = c["quote"]

    clustered: List[Dict[str, Any]] = []
    for s in sorted(merged):
        m = merged[s]
        if clustered:
            last = clustered[-1]
            shared = set(last["rules"]) & set(m["rules"])
            # 只凭 status_or_error 这类泛信号不算同簇（否则连续报错会全部并成一个）：non_merge = 插件里 merge_key=false 的
            if s - last["_last_step"] <= 2 and (shared - non_merge):
                last["_last_step"] = s
                last["cluster_steps"].append(s)
                last["rules"] = sorted(set(last["rules"]) | set(m["rules"]))
                last["strength"] = max(last["strength"], m["strength"])
                if m["source"] == "hard_error":
                    last["source"] = "hard_error"
                continue
        m["_last_step"] = s
        m["cluster_steps"] = [s]
        clustered.append(m)

    out: List[Dict[str, Any]] = []
    mctx = signal_engine.MergeCtx(events)
    for m in clustered:
        s = m["step_index"]
        # 标记位（如 recovered）先落键，位置固定在 quote 之后、candidate_id 之前——candidates.v1 的键序
        signal_engine.init_markers(m, reg)
        m["candidate_id"] = f"C{s + 1:03d}"
        m["cluster_size"] = len(m["cluster_steps"])
        m.pop("_last_step", None)
        # 合并后才能判的信号（cluster / infrastructure_hint / recovered）：各在自己的插件文件里
        signal_engine.apply_post_merge(m, mctx, reg)
        m["lane"] = "hard" if m["source"] == "hard_error" else "silent"
        out.append(m)
    out.sort(key=lambda x: (-x["strength"], x["step_index"]))
    for i, c in enumerate(out, 1):
        c["rank"] = i
    return out


# ---------------- 四段归位 ----------------
def is_journal(events: List[Dict[str, Any]]) -> bool:
    for i in range(1, len(events)):
        inp = " ".join(str(events[i].get("input") or "").split())[:40]
        prev = " ".join(str(events[i - 1].get("output") or "").split())[:40]
        if inp and inp == prev:
            return True
    return False


def parse_call(head: str) -> Dict[str, str]:
    m = re.match(r"\s*(\S+)\s*(\{.*)?$", head.strip())
    if not m:
        return {"tool": "bash", "command": norm_cmd(head)}
    tool, body = m.group(1), m.group(2) or ""
    try:
        j = json.loads(body)
        cmd = j.get("command") or norm_cmd(body)
    except Exception:
        cmd = head.strip()
    if cmd.lower().startswith(tool.lower()):
        cmd = cmd[len(tool):].strip()
    return {"tool": tool, "command": cmd}


def segment(e: Dict[str, Any], journal: bool, prev_e: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """把事件归位为 thought/text/tool_call/tool_result 四段。"""
    belief = str(e.get("belief") or "").strip()
    out = str(e.get("output") or "")
    err = str(e.get("error") or "").strip()
    et = str(e.get("event_type") or "")
    thought, text, call, result = belief or None, None, None, None
    meta = e.get("meta") or {}
    role = meta.get("role")

    if meta.get("source") == "agent-insight" and (et != "agent.step" or role or meta.get("tool")):
        if role == "tool" or et == "tool_result":
            result = {"output": out}
        elif meta.get("tool"):
            command, separator, returned = out.partition("\n->")
            call = {"tool": meta["tool"], "command": norm_cmd(command)}
            result = {"output": returned.strip()} if separator or err or e.get("status") == "failure" else None
        elif role == "assistant":
            text = out.strip() or None
            if text and belief.endswith(text):
                thought = belief[:-len(text)].strip() or None
        if result is not None:
            if err:
                result["error"] = err
            if meta.get("returncode") is not None:
                result["exit_code"] = meta["returncode"]
    elif et.startswith("final") or et == "observation" and journal:
        text = out.strip() or None
    elif journal:
        call = parse_call(out.split("→")[0] if "→" in out else out)
        body = err or (out.split("→", 1)[1] if "→" in out else "")
        result = {"output": body.strip()}
        m = EXIT_HINT.search(out)
        if m:
            result["exit_code"] = int(m.group(1))
    else:
        # 兼容把动作放在 output 头部的归一化轨迹。
        # 只取 output 的动作行，不把整段输出当命令——否则 call 与 result 显示同一段文本。
        cmd = str(e.get("input") or "").strip()
        if not cmd:
            head = out.split("\n-> ", 1)[0] if "\n-> " in out else out.split("\n", 1)[0]
            cmd = head
        call = {"tool": (e.get("meta") or {}).get("tool") or et,
                "command": norm_cmd(cmd)}
        result = {"output": out.strip()}
        if err:
            result["error"] = err

    return {"thought": thought or None, "text": text,
            "tool_call": call, "tool_result": result}


def error_of(e: Dict[str, Any]) -> bool:
    return e.get("status") == "failure" or bool(str(e.get("error") or "").strip())


def user_of(e: Dict[str, Any]) -> bool:
    agent = str(e.get("agent_name") or "").lower()
    role = (e.get("meta") or {}).get("role")
    return agent in USER_AGENTS or role == "user" or e.get("event_type") == "user_input"


# ---------------- 统一视图 ----------------
def signals_map(cands: List[Dict[str, Any]]) -> Dict[int, Dict[str, Any]]:
    """候选 → 节点视图的 signals 列表：去掉不占 sig: 位的（status_or_error 由 error 标志表达），补上标记位（recovered）。"""
    reg = signal_engine.load_signals()
    hidden = reg.view_hidden_ids()
    markers = reg.marker_ids()
    m: Dict[int, Dict[str, Any]] = {}
    for c in cands:
        sigs = [r for r in c["rules"] if r not in hidden]
        for mk in markers:
            if c.get(mk):
                sigs.append(mk)
        entry = {"signals": sigs, "lane": c["lane"], "strength": c["strength"],
                 "rank": c["rank"], "cluster_steps": c["cluster_steps"],
                 "quote": c["quote"]}
        m.setdefault(c["step_index"], entry)
    return m


def signal_location(event, rule, quote):
    out = str(event.get("output") or "")
    delimiter = "\n->" if "\n->" in out else "→"
    command, separator, result = out.partition(delimiter)
    meta = event.get("meta") or {}
    is_result = event.get("event_type") == "tool_result" or meta.get("role") == "tool"
    is_tool = bool(meta.get("tool") or separator or is_result)
    if rule in {"command_not_found", "timeout_killed", "masked_failure", "harness_reject",
                "repeated_persistent_failure", "missing_expected_output"}:
        return "result" if is_tool else "step"
    if rule in {"repeated_command", "completion_claim", "verification_target_mismatch", "stale_verification"} or rule.startswith("claim_"):
        _, cmd, _ = signal_engine.tool_evidence(event)
        if is_tool and (rule == "repeated_command" or (quote and quote in cmd and quote not in str(event.get("belief") or ""))):
            return "call"
    if user_of(event):
        return "step"
    fields = (("result", out), ("result", event.get("error"))) if is_result else (
        ("model", event.get("belief")),
        ("call", event.get("input") or command),
        ("result", result or event.get("error")),
    ) if is_tool else (("model", event.get("belief") or out), ("step", event.get("error")))
    normalize = lambda s: " ".join(str(s or "").split()).casefold()
    needle = normalize(quote)
    matches = [part for part, text in fields if needle and needle in normalize(text)]
    return matches[0] if len(matches) == 1 else None


def parse_select(expr: str, by_step: Dict[int, Any]) -> List[int]:
    """解析 "41,45" / "41-45" / "41,45,50-60" → 排序步号列表。"""
    steps = set()
    for part in expr.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            lo, hi = part.split("-", 1)
            for i in range(int(lo), int(hi) + 1):
                if i in by_step:
                    steps.add(i)
        elif int(part) in by_step:
            steps.add(int(part))
    return sorted(steps)


def clip(v: Any, n: int) -> str:
    v = " ".join(str(v or "").split())
    return v if len(v) <= n else v[:n]


def build_view(traj: Dict[str, Any], level: int = 1, mode: str = "summary",
               sel: Optional[str] = None, journal: Optional[bool] = None) -> Dict[str, Any]:
    events = traj.get("events") or []
    by_step = {e["step_index"]: e for e in events}
    if journal is None:
        journal = is_journal(events)
    raw_hits = scan_rules(events, goal=traj.get("goal") or "")
    cands = scan_v1_candidates(events, raw_hits)
    sig_map = signals_map(cands)
    hidden = signal_engine.load_signals().view_hidden_ids()
    hits_by_step = {}
    raw_rules = set()
    for hit in raw_hits:
        step = hit["step_index"]
        for rule in hit["rules"]:
            if rule not in hidden:
                raw_rules.add(rule)
                hits_by_step.setdefault(step, {})[rule] = signal_location(by_step[step], rule, hit["quote"])
    prev_of = {s: by_step.get(s - 1) for s in by_step}

    steps_out: List[Dict[str, Any]] = []
    auto_fallback = False
    for e in events:
        s = e["step_index"]
        seg = segment(e, journal, prev_of[s])
        sig_entry = sig_map.get(s)
        signals = (sig_entry or {}).get("signals") or []
        hits = {**dict.fromkeys(rule for rule in signals if rule not in raw_rules), **hits_by_step.get(s, {})}
        error = error_of(e)
        masked = "masked_failure" in hits
        text = seg["text"]
        user = user_of(e)

        if level == 0:
            keep = error or masked
        elif level == 1:
            keep = error or masked or (text is not None) or user or bool(signals) or bool(hits)
        else:
            keep = True
        if sel and s not in sel:
            continue
        if not keep:
            continue

        node = {"step_index": s, "event_id": e.get("event_id"),
                "event_type": e.get("event_type"), "agent": e.get("agent_name"),
                "level": level, "error": error, "signals": signals or [],
                "signal_locations": hits,
                "thought": seg["thought"], "text": seg["text"],
                "tool_call": seg["tool_call"], "tool_result": seg["tool_result"],
                "scan": ({"lane": sig_entry["lane"], "strength": sig_entry["strength"],
                          "rank": sig_entry["rank"],
                          "cluster_steps": sig_entry["cluster_steps"],
                          "recovered": cands[sig_entry["rank"] - 1].get("recovered", False)
                          if sig_entry else False} if sig_entry else None),
                "omitted": None}
        if mode == "summary":
            om = {}
            th = node["thought"]
            if th and len(th) > 160:
                om["thought"] = f"+{len(th) - 160} chars"
                node["thought"] = clip(th, 160)
            tr = (node["tool_result"] or {}).get("output")
            if tr and len(tr) > 160:
                om["tool_result.output"] = f"+{len(tr) - 160} chars"
                node["tool_result"]["output"] = clip(tr, 160)
            node["omitted"] = om or None
        steps_out.append(node)

    # 兜底：L1 为空而轨迹有事件 → 自动降级到 L2 并在视图里标明。
    # 某些轨迹没有 final_* 事件，状态可能均为 unknown。
    # 按 L1 定义会一个节点都选不出来；空主视图会让 [S3] 拿到空文件却浑然不知。
    if level == 1 and not steps_out and events:
        auto_fallback = True
        level = 2
        for e in events:
            s = e["step_index"]
            seg = segment(e, journal, prev_of[s])
            sig_entry = sig_map.get(s)
            node = {"step_index": s, "event_id": e.get("event_id"),
                    "event_type": e.get("event_type"), "agent": e.get("agent_name"),
                    "level": 2, "error": error_of(e),
                    "signals": (sig_entry or {}).get("signals") or [],
                    "signal_locations": hits_by_step.get(s, {}),
                    "thought": seg["thought"], "text": seg["text"],
                    "tool_call": seg["tool_call"], "tool_result": seg["tool_result"],
                    "scan": None, "omitted": None}
            if mode == "summary":
                om = {}
                th = node["thought"]
                if th and len(th) > 160:
                    om["thought"] = f"+{len(th) - 160} chars"
                    node["thought"] = clip(th, 160)
                tr = (node["tool_result"] or {}).get("output")
                if tr and len(tr) > 160:
                    om["tool_result.output"] = f"+{len(tr) - 160} chars"
                    node["tool_result"]["output"] = clip(tr, 160)
                node["omitted"] = om or None
            steps_out.append(node)

    view = {
        "trace": {"trace_id": traj.get("trace_id"), "steps": len(events),
                  "agent": traj.get("metadata", {}).get("agent") or (steps_out[0]["agent"] if steps_out else None),
                  "goal": traj.get("goal"),
                  "view": {"level": level, "mode": mode, "shown": len(steps_out),
                           "requested_level": 1 if auto_fallback else level,
                           "auto_fallback": auto_fallback,
                           "journal": journal,
                           "level_def": ("L0 = tool-error nodes only" if level == 0 else
                                         "L1 = L0 + model conclusion outputs + user/external inputs + signaled nodes"
                                         if level == 1 else "L2 = all steps")},
                  "note": "candidates: trajectory.py <traj> candidates | expand: trajectory.py <traj> node --index N --mode full"},
        "steps": steps_out,
    }
    return view


def render(view: Dict[str, Any]) -> None:
    tr = view["trace"]
    v = tr["view"]
    full = v["mode"] == "full"
    goal = tr.get("goal") or ""
    if not full:
        goal = clip(goal, 60)
    print(f"trace: {tr['trace_id']} | {tr['steps']} steps | agent: {tr['agent']} | "
          f"view: L{v['level']} {v['mode']} ({v['shown']} shown)")
    print(f"goal: {goal}")
    print(f"{'-' * 74}")
    for st in view["steps"]:
        fl = []
        if st["error"]:
            fl.append("ERR")
        if st["signals"]:
            fl.append("sig:" + "+".join(st["signals"][:2]) + ("…" if len(st["signals"]) > 2 else ""))
        sc = st.get("scan")
        sc_s = f"scan:{sc['lane']} {sc['strength']:.2f} rank{sc['rank']}" if sc else "scan:—"
        print(f"  #{st['step_index']:<4d} L{st['level']} [{'+'.join(fl) if fl else '—'}] {sc_s}")
        seg = st
        if seg["thought"]:
            om = (st["omitted"] or {}).get("thought")
            print(f"        thought: {seg['thought']}" + (f"  [{om}]" if om else ""))
        if seg["text"]:
            print(f"        text: {seg['text']}")
        if seg["tool_call"]:
            command = seg["tool_call"].get("command") or ""
            print(f"        call: {seg['tool_call'].get('tool')} {command if full else clip(command, 90)}")
        if seg["tool_result"]:
            om = (st["omitted"] or {}).get("tool_result.output")
            body = seg["tool_result"].get("output") or ""
            if not full:
                body = clip(body, 110)
            ex = seg["tool_result"].get("exit_code")
            print(f"        result: {body}" + (f"  [exit={ex}]" if ex is not None else "") + (f"  [{om}]" if om else ""))
        err_s = "true" if st["error"] else "false"
        sig_s = ", ".join(st["signals"]) if st["signals"] else "—"
        print(f"        ⟦ error={err_s} │ signals: {sig_s} ⟧")
    print(f"{'-' * 74}")
    print(f"{v['shown']} nodes (L{v['level']}). expand: trajectory.py <traj> node --index N --mode full | rank: trajectory.py candidates")
    total, shown = tr["steps"], v["shown"]
    if v.get("auto_fallback"):
        print(f"[兜底] 请求 L{v.get('requested_level', 1)} 为空 → 已自动降级 L{v['level']}（{shown}/{total}）。")
    elif total and shown / total < 0.4:
        # L1 太窄会让真显现点不在视图里，而 agent 通常不会自己发现"池子错了"。
        print(f"[警告] L{v['level']} 只选出 {shown}/{total} 个节点（{shown/total:.0%}）。"
              f"漏显现点的代价远大于多看节点——先用 --level 2 过一遍再开始评估。")


# ---------------- main ----------------
def main() -> int:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("trajectory", help="归一化 trajectory.json")
    sub = p.add_subparsers(dest="cmd", required=True)

    pn = sub.add_parser("nodes", help="统一节点视图（分级主干 + scan 子字段）")
    pn.add_argument("--level", type=int, choices=(0, 1, 2), default=1)
    pn.add_argument("--mode", choices=("summary", "full"), default="summary")
    pn.add_argument("--out", help="落盘 JSON 路径")
    pn.add_argument("--raw", action="store_true", help="stdout 输出 JSON 而非行式")

    ps = sub.add_parser("select", help="节点选择表达式：\"41,45\" / \"41-45\" / 混合")
    ps.add_argument("expr")
    ps.add_argument("--mode", choices=("summary", "full"), default="summary")

    pr = sub.add_parser("range", help="兼容入口：等价 select \"lo-hi\"")
    pr.add_argument("--from", dest="lo", type=int, required=True)
    pr.add_argument("--to", dest="hi", type=int, required=True)
    pr.add_argument("--mode", choices=("summary", "full"), default="summary")

    pe = sub.add_parser("node", help="展开单个节点（默认 full）")
    pe.add_argument("--index", type=int, required=True)
    pe.add_argument("--mode", choices=("summary", "full"), default="full")

    pc = sub.add_parser("candidates", help="可疑点排名（scan 子字段派生）")
    pc.add_argument("--out")

    sub.add_parser("stats", help="全景统计")

    a = p.parse_args()
    traj = load(a.trajectory)
    events = traj.get("events") or []
    by_step = {e["step_index"]: e for e in events}

    if a.cmd == "stats":
        total = len(events)
        view1 = build_view(traj, level=1, mode="summary")
        v1 = view1["steps"]
        vinfo = view1.get("trace", {}).get("view", {})
        v0 = build_view(traj, level=0, mode="summary")["steps"]
        sig_cnt: Dict[str, int] = defaultdict(int)
        for st in v1:
            for x in st["signals"]:
                sig_cnt[x] += 1
        if vinfo.get("auto_fallback"):
            # L1 一个都没选出来 → build_view 已自动降级 L2；这里若报 v1 的长度，
            # 会显示成 "L1=全部步数"，与 nodes --level 1 的实际输出自相矛盾。
            print(f"total={total}  L0(error)={len(v0)}  L1=0（[兜底] 已降级 L2）  L2={total}")
        else:
            print(f"total={total}  L0(error)={len(v0)}  L1={len(v1)}  L2={total}")
        print("signals:", dict(sig_cnt) or "—")
        # 键按字典序输出：原先取自 set，跨进程的迭代顺序不稳定，同一轨迹两次 stats 输出会不一样
        for field in ("event_type", "status"):
            tally: Dict[str, int] = defaultdict(int)
            for e in events:
                tally[str(e.get(field))] += 1
            print(f"{field}:", dict(sorted(tally.items())))
        return 0

    if a.cmd == "nodes":
        view = build_view(traj, level=a.level, mode=a.mode)
        if a.out:
            Path(a.out).write_text(json.dumps(view, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if a.raw:
            print(json.dumps(view, ensure_ascii=False, indent=2))
        else:
            render(view)
        return 0

    if a.cmd in ("select", "range"):
        if a.cmd == "range":
            expr = f"{a.lo}-{a.hi}"
            mode = a.mode
        else:
            expr, mode = a.expr, a.mode
        sel = parse_select(expr, by_step)
        if not sel:
            raise SystemExit(f"表达式 {expr!r} 未命中任何 step")
        view = build_view(traj, level=2, mode=mode, sel=set(sel))
        render(view)
        return 0

    if a.cmd == "node":
        if a.index not in by_step:
            raise SystemExit(f"step_index={a.index} 不存在")
        view = build_view(traj, level=2, mode=a.mode, sel={a.index})
        print(json.dumps(view["steps"][0], ensure_ascii=False, indent=2))
        return 0

    if a.cmd == "candidates":
        cands = scan_v1_candidates(events, goal=traj.get("goal") or "")
        if a.out:
            Path(a.out).write_text(json.dumps(
                {"schema": "candidates.v1", "trace_id": traj.get("trace_id"),
                 "generated_by": "trajectory.py candidates", "candidates": cands},
                ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for c in cands:
            flag = "!" if c["lane"] == "hard" else "?"
            print(f"{flag} {c['candidate_id']} [{c['lane']}] step={c['step_index']:3d} "
                  f"str={c['strength']:.2f} {'+'.join(c['rules'])}"
                  + (" recovered" if c.get("recovered") else ""))
            print(f"    {c['quote'][:140]}")
        if not cands:
            # 空输出会被误读成"命令没跑"。机械规则零命中是合法结论（静默故障轨迹很常见），
            # 但必须说出来，否则 agent 会以为工具坏了或据此认定轨迹无故障。
            print("0 个候选：规则引擎未命中任何机械信号。")
            print("  这是合法结果，不等于无故障——无信号轨迹的故障要靠 [S3.2] 四类强制扫描发现。")
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
