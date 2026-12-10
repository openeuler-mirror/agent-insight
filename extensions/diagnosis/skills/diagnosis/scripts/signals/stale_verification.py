"""完成时，同一路径的最后一次成功执行早于对该文件的明确修改。"""

from collections import defaultdict

from signal_engine import execution_scope
from verification_evidence import file_actions, goal_artifacts

SPEC = {
    "id": "stale_verification",
    "name": "产物修改后沿用旧验证",
    "kind": "trace",
    "source": "risk_sweep",
    "strength": 0.65,
    "requires": ["completion_claim"],
    "merge_key": False,
}


def detect(ctx):
    claims = {hit["step_index"]: hit["quote"] for hit in ctx.hits_of("completion_claim")}
    if not claims:
        return
    targets = goal_artifacts(ctx.goal)
    if not targets:
        return
    checked = defaultdict(set)
    changed = defaultdict(set)
    for event in ctx.events:
        scope = execution_scope(event)
        if (quote := claims.get(event["step_index"])) and changed[scope]:
            yield ctx.hit(event, quote=quote)
            changed[scope].clear()
        for action, path in file_actions(event):
            if path not in targets:
                continue
            if action == "verify":
                checked[scope].add(path)
                changed[scope].discard(path)
            elif action == "edit" and path in checked[scope]:
                changed[scope].add(path)
