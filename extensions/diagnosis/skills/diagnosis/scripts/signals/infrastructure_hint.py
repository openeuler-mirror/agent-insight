"""基础设施异常：候选所在步的文本含超时 / 被杀 / 限流 / 429 / 503 / 连接被拒。

只给已经是候选的步骤补这个信号（它本身不产生候选）。
"""

import re
from signal_engine import error_evidence

SPEC = {
    "id": "infrastructure_hint",
    "name": "基础设施异常",
    "kind": "post_merge",
}

INFRA_RE = re.compile(r"\b(?:timed out|connection refused|rate limit(?:ed| exceeded)?|HTTP(?:/\d(?:\.\d)?)?\s+(?:429|503)|429 Too Many Requests|503 Service Unavailable)\b", re.I)


def detect(cand, ctx):
    if INFRA_RE.search(error_evidence(ctx.event_of(cand))):
        yield "infrastructure_hint"
