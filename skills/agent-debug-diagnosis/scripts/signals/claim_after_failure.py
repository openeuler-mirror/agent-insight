"""失败后声称：完成声明之前 3 步内有 failure——失败了还声称完成，强信号。

与 claim_without_recent_verification 互斥：本信号优先（它更强、更具体）。
"""

from signal_engine import is_masked_failure

SPEC = {
    "id": "claim_after_failure",
    "name": "失败后声称",
    "kind": "context",
    "source": "risk_sweep",
    "strength": 0.9,
    "requires": ["completion_claim"],
}


def detect(e, ctx):
    step = e["step_index"]
    if not ctx.hit_at("completion_claim", step):
        return
    failed_before = any(x.get("agent_name") == e.get("agent_name") and
                        (x.get("status") == "failure" or x.get("error") or is_masked_failure(x))
                        for k in (1, 2, 3) if (x := ctx.event_at(step - k)) is not None)
    if failed_before:
        quote = next(h["quote"] for h in ctx.hits_of("completion_claim") if h["step_index"] == step)
        yield ctx.hit(e, quote=quote)
