"""命令不存在：明确的采集标记或工具返回。"""

import re
from signal_engine import error_evidence

SPEC = {
    "id": "command_not_found",
    "name": "命令不存在",
    "kind": "event",
    "source": "hard_error",
    "strength": 0.55,
}


COMMAND_NOT_FOUND = re.compile(r"^\s*(?:[^\n]*:\s*command not found|\(command not found in terminal output\))\s*$", re.I | re.M)


def detect(e, ctx):
    sig = (e.get("meta") or {}).get("observed_signal")
    match = COMMAND_NOT_FOUND.search(error_evidence(e))
    if sig == "command_not_found" or match:
        yield ctx.hit(e, quote=match.group().strip() if match else ctx.quote_for(e))
