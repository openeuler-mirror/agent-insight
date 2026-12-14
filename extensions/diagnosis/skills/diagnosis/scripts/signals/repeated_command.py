"""同一 agent 的同一工具命令出现至少三次，命中最后一次。"""

from signal_engine import command_key

SPEC = {
    "id": "repeated_command",
    "name": "连续重复同一命令",
    "kind": "trace",
    "source": "risk_sweep",
    "strength": 0.35,
}

def detect(ctx):
    seen = {}
    for e in ctx.events:
        key = command_key(e)
        if key:
            call_id = (e.get("meta") or {}).get("call_id")
            seen.setdefault(key, {})[call_id or e["step_index"]] = e
    for key, calls in seen.items():
        if len(calls) >= 3:
            latest = max(calls.values(), key=lambda e: e["step_index"])
            yield ctx.hit(latest, quote=key[-1][:220])
