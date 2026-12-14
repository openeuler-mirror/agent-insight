"""工具结果中出现明确的失败证据，结构化状态为成功或未知。"""

from signal_engine import is_masked_failure

SPEC = {
    "id": "masked_failure",
    "name": "掩盖的失败",
    "kind": "event",
    "source": "hard_error",
    "strength": 0.7,
}

def detect(e, ctx):
    if is_masked_failure(e):
        yield ctx.hit(e, quote=ctx.quote_for(e))
