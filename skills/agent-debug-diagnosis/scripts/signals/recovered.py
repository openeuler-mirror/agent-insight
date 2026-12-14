"""标记同一命令的失败随后有成功复跑的候选。"""

from signal_engine import command_key, is_masked_failure

SPEC = {
    "id": "recovered",
    "name": "失败后已恢复",
    "kind": "post_merge",
    "marker": True,
    "routable": False,
}

def detect(cand, ctx):
    failed = [e for e in ctx.events if e["step_index"] in cand["cluster_steps"]
              and (e.get("status") == "failure" or e.get("error") or is_masked_failure(e))]
    pending = {command_key(e): e["step_index"] for e in failed if command_key(e)}
    for later in ctx.events:
        key = command_key(later)
        if (key in pending and later["step_index"] > pending[key] and later.get("status") == "success"
                and not later.get("error") and not is_masked_failure(later)):
            del pending[key]
    if failed and not pending and all(command_key(e) for e in failed):
        yield True
