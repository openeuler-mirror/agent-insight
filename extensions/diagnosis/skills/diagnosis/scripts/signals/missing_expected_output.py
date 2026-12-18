"""工具已返回，但返回中没有正文。"""

from signal_engine import tool_evidence
from verification_evidence import empty_result_wrapper

SPEC = {
    "id": "missing_expected_output",
    "name": "工具无输出",
    "kind": "event",
    "source": "risk_sweep",
    "strength": 0.35,
    "routable": False,
    "merge_key": False,
}

SUCCESS_WITHOUT_OUTPUT = "(command executed successfully with no output)"


def detect(event, ctx):
    output = event.get("output")
    if output is None or str(event.get("error") or "").strip():
        return
    meta = event.get("meta") or {}
    standalone = event.get("event_type") == "tool_result" or meta.get("role") == "tool"
    if not standalone and not (meta.get("tool") and "\n->" in output):
        return
    _, _, result = tool_evidence(event)
    result = result.strip()
    if not result or result.casefold() == SUCCESS_WITHOUT_OUTPUT or empty_result_wrapper(result):
        yield ctx.hit(event, quote=result)
