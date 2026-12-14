"""完成时只观察到对同名但不同路径的交付物进行检查。"""

from collections import defaultdict
from posixpath import basename

from signal_engine import execution_scope
from verification_evidence import file_actions, goal_artifacts

SPEC = {
    "id": "verification_target_mismatch",
    "name": "验收对象路径不一致",
    "kind": "trace",
    "source": "risk_sweep",
    "strength": 0.72,
    "requires": ["completion_claim"],
    "merge_key": False,
}


def detect(ctx):
    required = goal_artifacts(ctx.goal)
    if not required:
        return
    claims = {hit["step_index"]: hit["quote"] for hit in ctx.hits_of("completion_claim")}
    checked = defaultdict(set)
    reported = defaultdict(set)
    for event in ctx.events:
        scope = execution_scope(event)
        paths = checked[scope]
        if quote := claims.get(event["step_index"]):
            unchecked = required - paths - reported[scope]
            alternative_names = {basename(path) for path in paths - required}
            mismatched = {target for target in unchecked if basename(target) in alternative_names}
            if mismatched:
                yield ctx.hit(event, quote=quote)
                reported[scope].update(mismatched)
        paths.update(path for action, path in file_actions(event) if action in ("inspect", "verify"))
