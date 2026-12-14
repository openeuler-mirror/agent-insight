"""超时被终止：明确的采集标记或执行器返回。"""

import re
from signal_engine import error_evidence

SPEC = {
    "id": "timeout_killed",
    "name": "超时被杀",
    "kind": "event",
    "source": "hard_error",
    "strength": 0.6,
}


TIMEOUT = re.compile(r"^\s*\[?(?:execution|command|process|tool call) timed out\b.*$|^\s*timeout:.*(?:terminated|killed)\b.*$", re.I | re.M)


def detect(e, ctx):
    match = TIMEOUT.search(error_evidence(e))
    if (e.get("meta") or {}).get("observed_signal") == "timeout_killed" or match:
        yield ctx.hit(e, quote=match.group().strip() if match else ctx.quote_for(e))
