#!/usr/bin/env python3
"""校验 agent-debug-diagnosis 的 output.json。

检查故障分组、模式、发展时间线、故障影响、判定依据和修复建议。
提供 --nodes 时核对 silent；提供 --candidates 时核对候选留痕。
发展节点顺序和必填项由模式的 [timeline] 定义。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fault_mode_registry

LEVELS = ("高", "中", "低")
LIFECYCLE = {"active", "repaired", "recurred"}
FIX_DIMENSION_LABELS = json.loads(
    (Path(__file__).resolve().parent.parent / "assets" / "fix-dimensions.json").read_text(encoding="utf-8")
)


def fmlib_ok(ft: str, known: set) -> bool:
    """fm_type 合法性：词表内，或词表外逃生通道 custom.<名称>。"""
    try:
        import fault_mode_registry
        return fault_mode_registry.is_legal_type(ft, known)
    except Exception:
        return ft in known


def load_fm(fm_path: Path) -> Tuple[Optional[set], Dict[str, Dict[str, Any]], str]:
    if not fm_path.is_dir():
        return None, {}, f"模式库目录不存在：{fm_path}"
    try:
        patterns = fault_mode_registry.load_patterns(fm_path)
    except Exception as e:
        return None, {}, f"模式库读取失败：{type(e).__name__}: {e}"
    if not patterns:
        return None, {}, f"模式库为空（{fm_path} 下没有 *.toml）"
    return set(patterns), patterns, ""


EARLY_EXCLUSION = "初筛排除"


def early_exclusion_error(candidate, events):
    if candidate.get("level") != EARLY_EXCLUSION:
        return None
    reason = candidate.get("reason")
    if (not valid_text(reason) or candidate.get("confirmed") is not False
            or candidate.get("disposition") != {"status": "excluded", "reason": reason}):
        return "初筛排除须提供理由，并标为未确认和已排除"
    if not valid_quotes(candidate.get("exclusion_evidence"), events):
        return "初筛排除须提供可核对的轨迹原文 exclusion_evidence"
    return None


def check_candidates(path: str, out: List[Dict[str, Any]], strict=False, events=None) -> Tuple[bool, str]:
    """CHECK13：候选列表留痕。每条候选都要有闸门结论；清单里的确认条目必须能追溯到已确认候选。"""
    cp = Path(path)
    if not cp.exists():
        return False, f"候选列表不存在：{path}（[S3.3] 合并落盘、[S4.4] 回写结论；无候选也要落盘 []）"
    try:
        data = json.loads(cp.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"候选列表不是合法 JSON：{exc}"
    cands = data.get("candidates") if isinstance(data, dict) else data
    if not isinstance(cands, list):
        return False, "候选列表须是数组（或含 candidates 数组的对象）"
    errs: List[str] = []
    confirmed: set = set()
    n_conf = 0
    by_candidate = {}
    reported = set()
    published = {(item.get('step_index'), f.get('fm_type')) for item in out
                 if isinstance(item, dict) and isinstance(item.get('fm_list'), list)
                 for f in item['fm_list'] if isinstance(f, dict)
                 and isinstance(item.get('step_index'), int) and isinstance(f.get('fm_type'), str)}
    for i, c in enumerate(cands):
        if not isinstance(c, dict):
            errs.append(f"候选 {i}: 不是对象")
            continue
        ft = c.get("fm_id") or c.get("fm_type")
        tag = f"候选 {i}({ft})" if ft else f"候选 {i}"
        if not ft or not isinstance(ft, str):
            errs.append(f"{tag}: 缺 fm_id")
        step = c.get("step_index")
        if type(step) is not int or step < 0:
            errs.append(f"{tag}: step_index 须为非负整数")
            continue
        if not isinstance(ft, str) or not ft:
            continue
        if problem := early_exclusion_error(c, events or {}):
            errs.append(f"{tag}: {problem}")
        if c.get("level") == EARLY_EXCLUSION and (step, ft) in published:
            errs.append(f"{tag}: 初筛排除的步骤和模式不得纳入最终清单")
        conf = c.get("confirmed")
        if not isinstance(conf, bool):
            errs.append(f"{tag}: 缺 confirmed（true/false）——候选的生死只由 [S4] 闸门决定")
        elif conf:
            n_conf += 1
            confirmed.add((c.get("step_index"), ft))
        elif not str(c.get("reason") or c.get("verdict") or "").strip():
            errs.append(f"{tag}: 未确认却没写 reason（否决理由必须留痕）")
        if strict or "disposition" in c:
            cid = c.get("candidate_id")
            decision = c.get("disposition")
            if not isinstance(cid, str) or not cid.strip() or cid in by_candidate:
                errs.append(f"{tag}: candidate_id 缺失或重复")
                continue
            if not isinstance(decision, dict):
                errs.append(f"{tag}: 缺 disposition")
                continue
            by_candidate[cid] = decision
            status = decision.get("status")
            if status not in ("reported", "repaired", "duplicate", "excluded"):
                errs.append(f"{tag}: disposition.status 无效")
            elif status == "reported":
                key = (c.get("step_index"), ft)
                if conf is not True or key in reported:
                    errs.append(f"{tag}: 纳入需已确认，且同一问题只能有一条主候选")
                reported.add(key)
            elif (not isinstance(decision.get("reason"), str) or not decision["reason"].strip()
                  or status == "repaired" and conf is not True):
                errs.append(f"{tag}: 排除须说明原因；已修复须先确认")
    for cid, decision in by_candidate.items():
        if decision.get("status") == "duplicate":
            target = decision.get("related_candidate_id")
            if not isinstance(target, str) or by_candidate.get(target, {}).get("status") not in ("reported", "repaired"):
                errs.append(f"{cid}: 合并须指向已纳入或已修复的主候选")
    if (strict or by_candidate) and reported != published:
        errs.append("候选处置与最终清单不一致")
    for step, ft in sorted(published - confirmed):
        errs.append(f"step {step}/{ft}: 清单里的确认条目在候选列表里没有已确认候选"
                    "——确认只能来自 [S4] 闸门")
    if errs:
        return False, "; ".join(errs[:4])
    return True, f"{len(cands)} 条候选，{n_conf} 条确认"


def norm(s: str) -> str:
    return " ".join(str(s).split())


def event_text(e: Dict[str, Any]) -> str:
    return "\n".join(str(e.get(k) or "") for k in ("input", "belief", "output", "error"))


def quote_ok(ref: Dict[str, Any], ev: Optional[Dict[str, Any]]) -> bool:
    if ev is None:
        return False
    needle = norm(ref.get("quote") or "")
    return bool(needle) and needle in norm(event_text(ev))


FINDING_FIELDS = {"fm_type", "name", "summary", "level", "confidence", "lifecycle", "silent",
                  "development", "impacts", "evidence", "fix"}


def valid_text(value):
    return isinstance(value, str) and bool(value.strip())


def valid_summary(summary):
    return isinstance(summary, list) and 2 <= len(summary) <= 3 and all(map(valid_text, summary))


def check_point(point, steps):
    if not isinstance(point, dict) or set(point) != {"step_index", "event_id", "note"}:
        return "只接受 step_index、event_id、note"
    step = point["step_index"]
    if (type(step) is not int or step not in steps or not isinstance(point["event_id"], str)
            or point["event_id"] != str(steps[step].get("event_id"))):
        return "未指向同一个真实轨迹步骤和事件"
    if not valid_text(point["note"]):
        return "缺少说明"
    return None


def check_development(development, pattern, manifestation, steps):
    if not isinstance(development, dict) or set(development) - (set(fault_mode_registry.DEVELOPMENT_ROLES) | {"additional_points"}):
        return ["development 必须是四角色对象，只允许声明的角色与 additional_points"]
    definition_errors = fault_mode_registry.timeline_definition_errors(pattern.get("timeline", {}))
    if definition_errors:
        return definition_errors
    errors = []
    located = {}
    for role in fault_mode_registry.DEVELOPMENT_ROLES:
        if role not in development:
            if role in fault_mode_registry.REQUIRED_DIAGNOSIS_ROLES:
                errors.append(f"缺少必填的发展角色 {role}")
            continue
        point = development[role]
        if role == "root_cause" and point is None and fault_mode_registry.allows_unlocated_root(pattern):
            continue
        if problem := check_point(point, steps):
            errors.append(f"发展角色 {role} {problem}")
            continue
        located[role] = point["step_index"]
        if role == "manifestation" and located[role] != manifestation:
            errors.append("故障现象必须与故障分组的显现步一致")
        elif located[role] > manifestation:
            errors.append(f"发展角色 {role} 不得晚于故障现象")
    if "direct_cause" in located:
        for role in ("trigger", "root_cause"):
            if role in located and located[role] > located["direct_cause"]:
                errors.append(f"发展角色 {role} 不得晚于直接原因")

    nodes = development.get("additional_points", [])
    if not isinstance(nodes, list):
        return errors + ["additional_points 须为附加单点数组"]
    custom = fault_mode_registry.timeline_nodes(pattern)
    order = {kind: index for index, kind in enumerate(fault_mode_registry.timeline_order(pattern))}
    required = {key for key, node in custom.items() if node.get("required") is True}
    seen = set()
    prev_step, prev_rank = -1, -1
    for node in nodes:
        if not isinstance(node, dict) or set(node) != {"kind", "step_index", "event_id", "note"}:
            errors.append("每个发展节点只接受 kind、step_index、event_id、note")
            continue
        kind, step = node["kind"], node["step_index"]
        if not isinstance(kind, str) or kind not in order or kind in fault_mode_registry.DEVELOPMENT_ROLES:
            errors.append(f"未声明的发展节点类别 {kind!r}")
            continue
        if kind in seen and kind != "progression":
            errors.append(f"发展节点 {kind} 只允许出现一次")
        seen.add(kind)
        if problem := check_point({key: node[key] for key in ("step_index", "event_id", "note")}, steps):
            errors.append(f"发展节点 {kind} {problem}")
            continue
        rank = order[kind]
        conflicts_with_role = any(
            (order[role] < rank and anchored > step) or (order[role] > rank and anchored < step)
            for role, anchored in located.items() if role in order
        )
        if rank < prev_rank or step < prev_step or step > manifestation or conflicts_with_role:
            errors.append(f"发展节点 {kind} 不符合模式顺序或轨迹步序")
        prev_step, prev_rank = step, rank
    for kind in sorted(required - seen):
        errors.append(f"缺少必填的发展节点 {kind}")
    return errors


def valid_quotes(quotes, events, min_step=None, require_explanation=False):
    if not isinstance(quotes, list) or not 1 <= len(quotes) <= 5:
        return False
    fields = {"event_id", "quote", "explanation"} if require_explanation else {"event_id", "quote"}
    for ref in quotes:
        if (not isinstance(ref, dict) or set(ref) != fields
                or not isinstance(ref["event_id"], str) or not valid_text(ref["quote"])
                or (require_explanation and not valid_text(ref["explanation"]))):
            return False
        event = events.get(ref["event_id"])
        if event is None or not quote_ok(ref, event):
            return False
        step = event.get("step_index")
        if min_step is not None and (type(step) is not int or step < min_step):
            return False
    return True


def check_development_evidence(development, evidence, events):
    referenced = {entry["event_id"] for entry in evidence}
    for role in ("trigger", "direct_cause"):
        if point := development.get(role):
            if point["event_id"] not in referenced:
                yield f"发展角色 {role} 须在判定依据中引用对应事件"
    if development["root_cause"] is None:
        event_id = development["manifestation"]["event_id"]
        original = norm("\n".join(str(events[event_id].get(k) or "") for k in ("input", "output", "error")))
        if not any(ref["event_id"] == event_id and norm(ref["quote"]) in original for ref in evidence):
            yield "外部故障未定位根因时，判定依据须引用显现事件的原始输入、输出或错误"


def check_impacts(impacts, earliest_step, events):
    if not isinstance(impacts, list) or not impacts:
        return ["impacts 须为非空数组；没有可核对的故障影响时省略"]
    errors = []
    for i, impact in enumerate(impacts, 1):
        if (not isinstance(impact, dict) or set(impact) != {"kind", "summary", "evidence"}
                or impact["kind"] not in ("observed", "risk") or not valid_text(impact["summary"])):
            errors.append(f"第 {i} 条影响须包含 kind、summary、evidence")
        elif not valid_quotes(impact["evidence"], events, min_step=earliest_step):
            errors.append(f"第 {i} 条影响须引用故障发生当步或后续事件的 1–5 条可核对原文")
    return errors


def check_fix(fix):
    if not isinstance(fix, dict) or set(fix) != {"actions", "verification"}:
        return ["fix 只接受 actions 和 verification"]
    errors = []
    actions = fix["actions"]
    if not isinstance(actions, list) or not actions:
        errors.append("fix.actions 须包含至少一条修复建议")
    else:
        for i, item in enumerate(actions, 1):
            if (not isinstance(item, dict) or set(item) != {"dimension", "action"}
                    or not valid_text(item["action"])):
                errors.append(f"第 {i} 条建议须包含 dimension 和非空 action")
            elif not isinstance(item["dimension"], str) or item["dimension"] not in FIX_DIMENSION_LABELS:
                errors.append(f"第 {i} 条建议的 dimension 须为 {', '.join(FIX_DIMENSION_LABELS)} 之一")
    if not valid_text(fix["verification"]):
        errors.append("fix.verification 须提供一条复测通过标准")
    return errors


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--trajectory", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--fm", help="模式库目录（默认 references/fault-modes/）")
    p.add_argument("--nodes", help="nodes.json（可选；trajectory.py nodes 产出，提供时按 CHECK12 核对 silent 机械一致性）")
    p.add_argument("--candidates", help="candidates.json（可选；[S3.3] 合并落盘的候选列表，提供时按 CHECK13 核对闸门留痕）")
    p.add_argument("--expect-faults", action="store_true", help="空清单视为失败")
    p.add_argument("--require-disposition", action="store_true", help="新运行要求完整候选去向")
    args = p.parse_args()
    if args.require_disposition and not args.candidates:
        p.error("--require-disposition requires --candidates")
    a_nodes_path = args.nodes

    traj = json.loads(Path(args.trajectory).read_text(encoding="utf-8"))
    out = json.loads(Path(args.output).read_text(encoding="utf-8"))
    fm_path = Path(args.fm) if args.fm else Path(__file__).resolve().parent.parent / "references" / "fault-modes"
    fm_ids, patterns, fm_err = load_fm(fm_path)
    results: List[Tuple[str, bool, str]] = []
    events = traj.get("events") or []
    by_step = {e.get("step_index"): e for e in events}
    by_id = {str(e.get("event_id")): e for e in events}

    # ---- CHECK1 结构 ----
    if not isinstance(out, list):
        results.append(("CHECK1 结构", False, "output.json 顶层数组"))
        print_results(results)
        return 2
    if len(out) == 0:
        ok = not args.expect_faults
        results.append(("CHECK1 结构", ok, "空清单（未确认故障）" +
                        ("" if ok else "——但 --expect-faults 指定了应有故障")))
        if args.candidates:
            results.append(("CHECK13 候选留痕", *check_candidates(args.candidates, out, args.require_disposition, by_id)))
        return 0 if print_results(results) == 0 else 2
    results.append(("CHECK1 结构", True, f"{len(out)} 个显现节点"))
    results.append(("CHECK0 模式库", fm_ids is not None,
                    f"{len(fm_ids or ())} 个模式，时间线节点由各模式定义" if fm_ids is not None
                    else fm_err))

    bad: Dict[str, List[str]] = {k: [] for k in
                                 ("CHECK2", "CHECK3", "CHECK4", "CHECK9", "CHECK12", "CHECK14", "CHECK15")}
    seen = set()
    steps_seen = set()
    n_fm = 0
    n_repaired = 0

    for item in out:
        if not isinstance(item, dict):
            bad["CHECK2"].append("报告分组须为对象")
            continue
        step, eid = item.get("step_index"), str(item.get("event_id") or "")
        ev = by_step.get(step) if type(step) is int else None
        if ev is None or str(ev.get("event_id")) != eid:
            bad["CHECK2"].append(f"step {step}: event_id 与轨迹不匹配")
            continue
        if step in steps_seen:
            bad["CHECK2"].append(f"step {step}: 同一节点被拆成多条（应合并进同一 fm_list）")
        steps_seen.add(step)
        fms = item.get("fm_list")
        if not isinstance(fms, list) or not fms:
            bad["CHECK2"].append(f"step {step}: fm_list 为空")
            continue

        for fm in fms:
            if not isinstance(fm, dict):
                bad["CHECK2"].append(f"step {step}: 故障须为对象")
                continue
            n_fm += 1
            ft = str(fm.get("fm_type") or "")
            tag = f"step {step}/{ft}"
            if not valid_text(fm.get("name")) or set(fm) - FINDING_FIELDS:
                bad["CHECK2"].append(f"{tag}: 故障须有标题且只允许协议规定的字段")
            if not valid_summary(fm.get("summary")):
                bad["CHECK2"].append(f"{tag}: summary 须包含 2–3 句面向用户的说明，每项为非空文本")
            if not isinstance(fm.get("fm_type"), str) or (fm_ids and not fmlib_ok(ft, fm_ids)):
                bad["CHECK2"].append(f"{tag}: fm_type 不在词表，也不是 custom.<名称> 形态")
            if fm.get("level") not in LEVELS:
                bad["CHECK2"].append(f"{tag}: level 非法")
            if (step, ft) in seen:
                bad["CHECK2"].append(f"{tag}: (step, fm_type) 重复")
            seen.add((step, ft))

            conf = fm.get("confidence")
            if conf not in LEVELS:
                bad["CHECK4"].append(f"{tag}: confidence 非法（应为 高/中/低）")
            lc = fm.get("lifecycle")
            if not isinstance(lc, str) or lc not in LIFECYCLE:
                bad["CHECK4"].append(f"{tag}: lifecycle 非法")
            elif lc == "repaired":
                n_repaired += 1
                if conf == "高":
                    bad["CHECK4"].append(f"{tag}: repaired 条目可信度不得为 高")
            if type(fm.get("silent")) is not bool:
                bad["CHECK4"].append(f"{tag}: silent 必须为布尔")

            for message in check_fix(fm.get("fix")):
                bad["CHECK9"].append(f"{tag}: {message}")

            pattern = patterns.get(ft, {})
            development = fm.get("development")
            development_errors = check_development(development, pattern, step, by_step)
            for message in development_errors:
                bad["CHECK15"].append(f"{tag}: {message}")
            evidence = fm.get("evidence")
            if not valid_quotes(evidence, by_id, require_explanation=True):
                bad["CHECK3"].append(f"{tag}: evidence 须包含 1–5 条判定依据，每条提供 explanation 和可核对的轨迹原文")
            elif not development_errors:
                for message in check_development_evidence(development, evidence, by_id):
                    bad["CHECK15"].append(f"{tag}: {message}")
            if "impacts" in fm and not development_errors:
                earliest_step = (development.get("root_cause") or development["manifestation"])["step_index"]
                for message in check_impacts(fm["impacts"], earliest_step, by_id):
                    bad["CHECK14"].append(f"{tag}: {message}")

    results.append(("CHECK2 节点/词表/严重度/标题/摘要/去重", not bad["CHECK2"], f"{n_fm} 条 fm"
                    if not bad["CHECK2"] else "; ".join(bad["CHECK2"][:4])))
    results.append(("CHECK3 判定依据", not bad["CHECK3"],
                    "合法" if not bad["CHECK3"] else "; ".join(bad["CHECK3"][:3])))
    results.append(("CHECK4 confidence/lifecycle/silent", not bad["CHECK4"],
                    f"repaired {n_repaired} 条" if not bad["CHECK4"] else "; ".join(bad["CHECK4"][:3])))
    results.append(("CHECK9 fix", not bad["CHECK9"], "齐全" if not bad["CHECK9"] else "; ".join(bad["CHECK9"][:3])))

    # ---- CHECK12 silent 机械一致性（--nodes 提供时） ----
    if a_nodes_path and not bad["CHECK2"]:
        nodes = json.loads(Path(a_nodes_path).read_text(encoding="utf-8"))
        node_err = {st.get("step_index"): bool(st.get("error")) for st in nodes.get("steps") or []}
        for item in out:
            ms = item.get("step_index")
            for fm in item.get("fm_list") or []:
                tag = f"step {ms}/{fm.get('fm_type')}"
                if ms not in node_err:
                    bad["CHECK12"].append(f"{tag}: 显现点 step 不在 nodes 视图中——--nodes 要给覆盖该步的视图"
                                      "（如 trajectory.py <轨迹> nodes --level 2 --out nodes_L2.json）")
                else:
                    expect_silent = not node_err[ms]
                    if bool(fm.get("silent")) != expect_silent:
                        bad["CHECK12"].append(
                            f"{tag}: silent={fm.get('silent')} 但 nodes 视图该步 error={node_err[ms]}"
                            f"（机械规则：显现点有报错→非静默）")
        results.append(("CHECK12 silent 机械一致性", not bad["CHECK12"],
                        "合法" if not bad["CHECK12"] else "; ".join(bad["CHECK12"][:3])))

    # ---- CHECK13 候选留痕（--candidates 提供时） ----
    if args.candidates and not bad["CHECK2"]:
        results.append(("CHECK13 候选留痕", *check_candidates(args.candidates, out, args.require_disposition, by_id)))

    results.append(("CHECK14 故障影响", not bad["CHECK14"], "合法" if not bad["CHECK14"] else "; ".join(bad["CHECK14"][:3])))
    results.append(("CHECK15 发展过程", not bad["CHECK15"], "合法" if not bad["CHECK15"] else "; ".join(bad["CHECK15"][:4])))

    if n_repaired:
        results.append(("W  repaired 条目提示", True,
                        f"{n_repaired} 条 repaired——通常应保留在候选列表并标记 repaired，不进最终清单"))

    failed = print_results(results)
    return 0 if failed == 0 else 2


def print_results(results) -> int:
    failed = 0
    for name, ok, msg in results:
        print(f"{'PASS' if ok else 'FAIL'}  {name}: {msg}")
        failed += 0 if ok else 1
    print()
    print("全部通过" if not failed else f"{failed} 项未通过")
    return failed


if __name__ == "__main__":
    raise SystemExit(main())
