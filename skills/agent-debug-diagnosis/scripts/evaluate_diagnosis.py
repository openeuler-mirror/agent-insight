#!/usr/bin/env python3
"""agent-debug-diagnosis 输出评测：拿标注对照 output.json，产出可回归的指标。

标注文件格式（--labels）：
{
  "case_id": {
    "step_base": 1,            // 标注步号基数（1-based 转 0-based）
    "faults": [
      {"manifestation_step": 36, "origin_step": 26,
       "fm_type": "judge.progress_error", "silent": false}
    ]
  }
}

指标（对每条标注找最佳匹配条目）：
  manifestation_hit@0/1   显现点步号命中
  origin_hit@0/1/3        根因步号命中
  fm_exact                故障模式完全一致
  evidence_coverage       匹配条目带 ≥1 条 evidence 的比例
  silent_agree            silent 标注与输出一致的比例
  confidence calibration  分箱

用法：
  python3 scripts/evaluate_diagnosis.py --cases-root ../traces/real --labels labels.json --out eval.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, List, Optional


def load(p: Path) -> Optional[Any]:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def hit(pred: Optional[int], gold: int, k: int) -> bool:
    return pred is not None and abs(pred - gold) <= k


def eval_case(case_dir: Path, spec: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    rep = load(case_dir / "output.json")
    if rep is None:
        rep_path = case_dir / "with_skill" / "outputs" / "output.json"
        rep = load(rep_path)
    if rep is None:
        return None
    shift = 1 if int(spec.get("step_base", 1)) == 1 else 0
    entries = []
    for item in rep:
        for fm in item.get("fm_list") or []:
            development = fm["development"]
            root = (development["root_cause"] if isinstance(development, dict)
                    else next((p for p in development if p["kind"] == "root_cause"), None))
            entries.append({
                "manifestation": item.get("step_index"),
                "origin": root["step_index"] if root else None,
                "fm_type": fm.get("fm_type"),
                "confidence": fm.get("confidence"),
                "n_evidence": len(fm["evidence"]),
                "silent": fm.get("silent"),
            })

    matched = []
    used = set()
    for f in spec.get("faults") or []:
        m_step = f["manifestation_step"] - shift
        o_step = None if f.get("origin_step") is None else f["origin_step"] - shift
        gold_fm = f.get("fm_type")
        best = None
        for i, e in enumerate(entries):
            if i in used:
                continue
            same_node = e["manifestation"] == m_step
            same_fm = e["fm_type"] == gold_fm
            score = (same_node and same_fm, same_node, same_fm)
            if best is None or score > best[0]:
                best = (score, i, e)
        if best and any(best[0]):
            used.add(best[1])
            e = best[2]
            matched.append({
                "gold_fm": gold_fm, "gold_m": m_step, "gold_o": o_step,
                "m_hit0": e["manifestation"] == m_step,
                "m_hit1": abs(e["manifestation"] - m_step) <= 1,
                "o_hit0": o_step is not None and hit(e["origin"], o_step, 0),
                "o_hit1": o_step is not None and hit(e["origin"], o_step, 1),
                "o_hit3": o_step is not None and hit(e["origin"], o_step, 3),
                "fm_exact": e["fm_type"] == gold_fm,
                "evidence": e["n_evidence"] >= 1,
                "silent_agree": f.get("silent") is None or e["silent"] == f.get("silent"),
                "confidence": e["confidence"],
            })
    unmatched = len(spec.get("faults") or []) - len(matched)
    return {"case": case_dir.name, "matched": matched, "unmatched_gold": unmatched,
            "extra_entries": max(0, len(entries) - len(matched))}


def aggregate(all_matched: List[Dict[str, Any]], records: List[Dict[str, Any]]) -> Dict[str, Any]:
    n = len(all_matched)
    def rate(key):
        return round(sum(1 for m in all_matched if m[key]) / n, 3) if n else None
    out = {
        "cases": len(records),
        "faults_gold": len(all_matched) + sum(r.get("unmatched_gold", 0) for r in records),
        "faults_matched": len(all_matched),
        "unmatched_gold_total": sum(r.get("unmatched_gold", 0) for r in records),
        "extra_entries_total": sum(r.get("extra_entries", 0) for r in records),
    }
    for k in KS:
        out[f"manifestation_hit@{k}"] = rate(f"m_hit{k}")
    out["origin_hit@0"] = rate("o_hit0")
    out["origin_hit@1"] = rate("o_hit1")
    out["origin_hit@3"] = rate("o_hit3")
    out["fm_exact"] = rate("fm_exact")
    out["evidence_coverage"] = rate("evidence")
    out["silent_agree"] = rate("silent_agree")
    return out


KS = (0, 1)


def calibration(all_matched):
    bins: Dict[int, List[Any]] = {}
    TIER = {"高": 0.9, "中": 0.75, "低": 0.5}
    for m in all_matched:
        c = TIER[m["confidence"]]
        bins.setdefault(int(c * 10), []).append({**m, "confidence": c})
    out = []
    for b in sorted(bins):
        vals = bins[b]
        acc = sum(1 for v in vals if v["fm_exact"] and v["o_hit3"]) / len(vals)
        out.append({"bin": f"{b/10:.1f}-{(b+1)/10:.1f}", "n": len(vals),
                    "mean_conf": round(sum(v["confidence"] for v in vals)/len(vals), 3),
                    "accuracy": round(acc, 3)})
    return out


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--cases-root", required=True)
    p.add_argument("--labels", required=True)
    p.add_argument("--out", default="evaluate_diagnosis.json")
    args = p.parse_args()

    labels = json.loads(Path(args.labels).read_text(encoding="utf-8"))
    records, allm = [], []
    for cid, spec in labels.items():
        rec = eval_case(Path(args.cases_root) / cid, spec)
        if rec is None:
            print(f"skip {cid}: 找不到 output.json")
            continue
        records.append(rec)
        allm.extend(rec["matched"])

    result = {"schema": "eval_agent_debug_diagnosis.v1",
              "aggregate": aggregate(allm, records),
              "calibration": calibration(allm),
              "cases": records}
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    a = result["aggregate"]
    print(f"cases={a['cases']}  gold_faults={a['faults_gold']}  matched={a['faults_matched']}  "
          f"unmatched_gold={a['unmatched_gold_total']}  extra_entries={a['extra_entries_total']}")
    print(f"  manifestation@0={a['manifestation_hit@0']} @1={a['manifestation_hit@1']}")
    print(f"  origin @0={a['origin_hit@0']} @1={a['origin_hit@1']} @3={a['origin_hit@3']}")
    print(f"  fm_exact={a['fm_exact']}  evidence={a['evidence_coverage']}  silent_agree={a['silent_agree']}")
    print(f"written: {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
