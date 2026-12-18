"""报错或失败状态：status=failure，或 error 字段非空。

最泛的信号：节点视图不给它占 sig: 位（由 error 标志表达），相邻候选也不单凭它并簇。
"""

SPEC = {
    "id": "status_or_error",
    "name": "报错或失败状态",
    "kind": "event",
    "source": "hard_error",
    "strength": 0.7,
    "hidden_in_view": True,
    "merge_key": False,
}


def detect(e, ctx):
    """status=failure 记 0.7；带 error 原文记 0.85（证据更硬）。"""
    status = str(e.get("status") or "")
    err = str(e.get("error") or "")
    if status == "failure" or err:
        yield ctx.hit(e, strength=0.85 if err else 0.7, quote=ctx.quote_for(e))
