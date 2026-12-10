"""Locate invalid source quotations using the unchanged PR711 validator; never write artifacts."""
import json
import sys
from pathlib import Path

workspace = Path(sys.argv[1])
sys.path.insert(0, str(workspace / "scripts"))
from verify_output import quote_ok, valid_text

trajectory = json.loads((workspace / "trajectory.json").read_text())
output = json.loads((workspace / "output.json").read_text())
events = {str(event["event_id"]): event for event in trajectory["events"]}
problems = []

def inspect(refs, path, explanations=False):
    if not isinstance(refs, list):
        return
    for index, ref in enumerate(refs):
        if not isinstance(ref, dict):
            continue
        event = events.get(str(ref.get("event_id")))
        if not quote_ok(ref, event):
            problems.append({"path": f"{path}[{index}]", "event_id": ref.get("event_id"),
                             "problem": "Unknown event or quote not found verbatim in that event's input/belief/output/error. Read that original event and copy its text exactly."})
        elif explanations and not valid_text(ref.get("explanation")):
            problems.append({"path": f"{path}[{index}].explanation", "problem": "A nonempty evidence explanation is required."})

if isinstance(output, list):
    for i, group in enumerate(output):
        for j, finding in enumerate(group.get("fm_list", []) if isinstance(group, dict) else []):
            if not isinstance(finding, dict):
                continue
            prefix = f"output[{i}].fm_list[{j}]"
            inspect(finding.get("evidence"), prefix + ".evidence", True)
            for k, impact in enumerate(finding.get("impacts", []) if isinstance(finding.get("impacts"), list) else []):
                if isinstance(impact, dict):
                    inspect(impact.get("evidence"), f"{prefix}.impacts[{k}].evidence")
print(json.dumps({"invalid_source_fields": problems[:20]}, ensure_ascii=False))
