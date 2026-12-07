"""提交被框架拒绝：报错原文含 found 0 actions / rejected / invalid response。"""

import re
from signal_engine import error_evidence

SPEC = {
    "id": "harness_reject",
    "name": "提交被框架拒绝",
    "kind": "event",
    "source": "hard_error",
    "strength": 0.4,
}

HARNESS_RE = re.compile(r"\bfound 0 actions\b|\b(?:submission|action|response) (?:was )?rejected\b|\binvalid (?:agent |tool )?response\b"
    r"|^\s*ERROR: Cannot execute multiple commands at once\.", re.I | re.M)


def detect(e, ctx):
    match = HARNESS_RE.search(error_evidence(e))
    if match:
        yield ctx.hit(e, quote=match.group())
