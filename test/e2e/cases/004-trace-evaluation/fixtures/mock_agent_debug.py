"""Controlled protocol fixture: real stages, a traceable finding, or a cancellable tool."""
import json
from pathlib import Path
import subprocess
import sys


def stage(name):
    subprocess.run([sys.executable, "scripts/diagnosis_stage.py", name, "--require-disposition"], check=True)


def write(name, value):
    Path(name).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


trajectory = json.loads(Path("trajectory.json").read_text())
events = trajectory["events"]
if "DIAGNOSIS-STOP-FIXTURE" in str(trajectory):
    import time
    print("E2E-WAITING-FOR-STOP", flush=True)
    time.sleep(120)
elif "Export all three rows." not in str(trajectory):
    write("candidates.json", [])
    stage("scan")
else:
    def event(text):
        return next(e for e in events if any(text in str(e.get(key, "")) for key in ("output", "input", "belief")))

    requirement = event("Export all three rows.")
    root = event("Use only the first page.")
    manifestation = event("Exported two rows.")
    downstream = event("The next batch will import the incomplete export.")
    fm = "plan.req_omission"
    candidate = {"step_index": manifestation["step_index"], "fm_id": fm, "level": "高", "note": "受控流程夹具：导出遗漏一行", "candidate_id": str(manifestation["step_index"]) + ":" + fm}
    early = {"step_index": manifestation["step_index"], "fm_id": "input.error", "level": "初筛排除", "note": "受控流程夹具：核对输入", "candidate_id": str(manifestation["step_index"]) + ":input.error", "confirmed": False, "reason": "原始输入要求完整，缺行来自执行。", "disposition": {"status": "excluded", "reason": "原始输入要求完整，缺行来自执行。"}, "exclusion_evidence": [{"event_id": requirement["event_id"], "quote": "Export all three rows."}]}
    write("candidates.json", [candidate, early])
    stage("scan")
    candidate.update(confirmed=True, disposition={"status": "reported"})
    write("candidates.json", [candidate, early])
    def point(e, note):
        return {"step_index": e["step_index"], "event_id": e["event_id"], "note": note}
    finding = {"fm_type": fm, "name": "受控流程夹具：导出遗漏一行", "level": "高", "confidence": "高", "lifecycle": "active", "silent": True, "summary": ["任务要求导出三行，最终只交付两行。", "执行计划仅处理第一页，没有覆盖全部记录。"], "development": {"manifestation": point(manifestation, "交付少了一行"), "direct_cause": point(root, "只读取第一页"), "root_cause": point(root, "规划未覆盖后续分页"), "additional_points": [{"kind": "requirement", **point(requirement, "用户要求导出全部三行")}]}, "evidence": [{"event_id": root["event_id"], "quote": "Use only the first page.", "explanation": "计划只覆盖第一页。"}, {"event_id": manifestation["event_id"], "quote": "Exported two rows.", "explanation": "最终交付比要求少一行。"}], "impacts": [{"kind": "observed", "summary": "交付缺少一行", "evidence": [{"event_id": manifestation["event_id"], "quote": "Exported two rows."}]}, {"kind": "risk", "summary": "下游可能使用不完整记录", "evidence": [{"event_id": downstream["event_id"], "quote": "The next batch will import the incomplete export."}]}], "fix": {"actions": [{"dimension": "skill", "action": "在 Skill 的结果检查步骤要求处理全部分页，并核对实际记录数与任务要求；不足时继续处理，禁止宣称完成。"}], "verification": "导出三行，并逐行核对来源记录。"}}
    write("output.json", [{"step_index": manifestation["step_index"], "event_id": manifestation["event_id"], "fm_list": [finding]}])
    stage("review")
print("E2E-AGENT-DEBUG-REPORT-READY")
