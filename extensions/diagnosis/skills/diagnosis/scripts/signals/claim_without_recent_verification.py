"""声明后无验证：完成声明之前 3 步里，没有任何一步是带验证字样（test / verify / check …）的成功步骤。"""

import re
from signal_engine import is_masked_failure, tool_evidence

SPEC = {
    "id": "claim_without_recent_verification",
    "name": "声明后无验证",
    "kind": "context",
    "source": "risk_sweep",
    "strength": 0.75,
    "requires": ["completion_claim", "claim_after_failure"],
}

VERIFY_RE = re.compile(
    r"\b(pytest|test|verify|check|assert|lint|build|curl|wget|probe|status|health)\b", re.I)


def detect(e, ctx):
    step = e["step_index"]
    # 失败后声称优先：那一步已由 claim_after_failure 记更强的信号，这里不重复记
    if not ctx.hit_at("completion_claim", step) or ctx.hit_at("claim_after_failure", step):
        return
    verified = any(x.get("status") == "success" and not x.get("error")
                   and x.get("agent_name") == e.get("agent_name") and not is_masked_failure(x)
                   and VERIFY_RE.search(tool_evidence(x)[1])
                   for k in (1, 2, 3) if (x := ctx.event_at(step - k)) is not None)
    if not verified:
        quote = next(h["quote"] for h in ctx.hits_of("completion_claim") if h["step_index"] == step)
        yield ctx.hit(e, quote=quote)
