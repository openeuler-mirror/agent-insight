"""同一执行中，未观察到修复动作便重试，并再次收到同一类持久错误。"""

import re

from signal_engine import command_key, error_evidence, execution_scope, is_masked_failure, tool_evidence

SPEC = {
    "id": "repeated_persistent_failure",
    "name": "同一持久错误后原样重试",
    "kind": "trace",
    "source": "risk_sweep",
    "strength": 0.7,
    "merge_key": False,
}

PERSISTENT_ERROR = re.compile(
    r"^[^\n]{0,220}(?:: command not found|\b(?:ModuleNotFoundError|ImportError|SyntaxError|"
    r"IndentationError):[^\n]+|\b[Ss]yntax error:[^\n]+|: No such file or directory|"
    r": Permission denied)[.!]?$",
    re.M,
)
READ_ONLY = re.compile(r"(?:pwd|(?:ls|cat|head|tail|stat) [^;&|<>$`\n]+)")


def detect(ctx):
    previous = {}
    for event in ctx.events:
        key = command_key(event)
        if key is None:
            if tool_evidence(event)[0]:
                previous.pop(execution_scope(event), None)
            continue
        scope, command = key[:-2], key[-1]
        if READ_ONLY.fullmatch(command):
            continue
        meta = event.get("meta") or {}
        call_id = meta.get("call_id")
        _, _, result = tool_evidence(event)
        if not result and not event.get("error") and event.get("status") not in ("success", "failure"):
            continue

        failure = event.get("status") == "failure" or event.get("error") or is_masked_failure(event)
        match = PERSISTENT_ERROR.search(error_evidence(event)) if failure else None
        if match is None:
            previous.pop(scope, None)
            continue

        signature = match.group().strip()
        last = previous.get(scope)
        if last and last[:2] == (key, signature):
            if last[2] and last[2] == call_id:
                continue
            if not last[3]:
                yield ctx.hit(event, quote=signature)
            previous[scope] = (key, signature, call_id, True)
        else:
            previous[scope] = (key, signature, call_id, False)
