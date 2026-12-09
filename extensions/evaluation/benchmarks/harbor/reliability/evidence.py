"""Check one trial's hook evidence against agent-hook/v1 and summarize it for the platform.

Reads only the trial's outputs: ``agent/hooks.jsonl`` written by the hook service,
``agent/reliability-bridge-errors.jsonl`` written by the bridge, and the rules the
trial ran. Some trials include a terminal-state receipt under the same directory.

A perturbed trial counts for robustness only when its evidence is strict: every
decided intervention was applied by the bridge, the changed result reached the
next model request, and the bridge never lost the hook service. A normal trial is
strict when the bridge reported in and nothing was perturbed.
"""
from __future__ import annotations
from datetime import datetime
import hashlib
import json
from pathlib import Path

from .hook.opencode_completion import FILENAME as COMPLETION_FILE

CONTRACT = "agent-hook/v1"
JIUWEN_COMPLETION_FILE = "jiuwen-reliability-completion.json"
EVENTS = {"bridge.ready", "tool.before", "tool.after", "prompt.before", "intervention.decided", "intervention.skipped",
          "host.applied", "model.feedback", "provider.retry", "provider.error", "watchdog.stopped"}
EVIDENCE_FILES = ("hooks.jsonl", "reliability-bridge-errors.jsonl", "reliability-hook-settings.json",
                  COMPLETION_FILE, JIUWEN_COMPLETION_FILE)


def sha(text):
    """Fingerprint text the way bridges report feedback."""
    return hashlib.sha256(text.encode()).hexdigest()


def read_lines(path):
    """Parse a JSON-lines file, or return an empty list when it is absent."""
    path = Path(path)
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.is_file() else []


def check_trial(agent_dir, rules, *, trial_name=None, events=None):
    """Return ``[(check, ok, detail)]`` for one trial's agent directory.

    Args:
        agent_dir: The trial's ``agent`` directory.
        rules: agent-hook/v1 rules of the trial's condition (empty for ``normal``).
        trial_name: Original Harbor directory name when verifying uploaded files.
        events: Already parsed hook events when available.
    """
    agent_dir = Path(agent_dir)
    results = []

    def check(name, ok, detail=""):
        results.append((name, bool(ok), detail))

    failures = read_lines(agent_dir / "reliability-bridge-errors.jsonl")
    check("bridge never lost the hook service", not failures,
          "; ".join(f"{f.get('hook')}: {f.get('reason')}" for f in failures[:3]))
    events = read_lines(agent_dir / "hooks.jsonl") if events is None else events
    check("hooks.jsonl recorded", events, "no events")
    if not events:
        return results
    first = events[0]
    pid = (first.get("payload") or {}).get("pid")
    check("first event is bridge.ready with the agent PID",
          first.get("hook") == "bridge.ready" and type(pid) is int and pid > 1, f"first={first.get('hook')} pid={pid}")
    check("events carry the contract and this trial's run_id",
          all(e.get("contract") == CONTRACT and e.get("run_id") == (trial_name or agent_dir.parent.name) for e in events))
    check("sequence numbers are 1..n without gaps", [e.get("sequence") for e in events] == list(range(1, len(events) + 1)))
    unknown = sorted({str(e.get("hook")) for e in events} - EVENTS)
    check("only agent-hook/v1 events", not unknown, ", ".join(unknown))
    calls = [e for e in events if e.get("hook") in ("tool.before", "tool.after")]
    check("tool events name the tool and call", all(e.get("tool") and e.get("call_id") for e in calls))
    before = {e["call_id"] for e in calls if e["hook"] == "tool.before"}
    orphans = sorted({e["call_id"] for e in calls if e["hook"] == "tool.after"} - before)
    check("every tool.after follows a tool.before of the same call", not orphans, ", ".join(orphans))

    decided = [e for e in events if e.get("hook") == "intervention.decided"]
    if not rules:
        check("normal condition has no interventions", not decided, f"{len(decided)} decided")
        return results
    budget = sum(rule.get("max_injections", 1) for rule in rules)
    check("at least one intervention, within max_injections", 0 < len(decided) <= budget,
          f"{len(decided)} decided, budget {budget}")
    for event in decided:
        decision = event.get("decision") or {}
        identity = (event.get("tool"), event.get("call_id"))
        label = f"[{decision.get('method')} {identity[0]}]"
        applied = [e for e in events if e.get("hook") == "host.applied"
                   and (e.get("payload") or {}).get("intervention_id") == decision.get("intervention_id")
                   and (e.get("tool"), e.get("call_id")) == identity]
        check(f"{label} bridge reported host.applied for the decided call", len(applied) == 1, f"{len(applied)} reports")
        if not applied:
            continue
        digest = applied[0]["payload"].get("feedback_sha256")
        if decision.get("action") == "error":
            check(f"{label} applied fingerprint is the injected message", digest == sha(decision.get("message") or ""))
            ran = [e for e in events if e.get("hook") == "tool.after" and (e.get("tool"), e.get("call_id")) == identity]
            check(f"{label} denied tool did not run", not ran, f"{len(ran)} tool.after")
        else:
            check(f"{label} applied fingerprint is the replacement text",
                  digest == sha((decision.get("payload") or {}).get("text") or ""))
        later = [e for e in events if e.get("hook") == "model.feedback" and e["sequence"] > applied[0]["sequence"]
                 and (e.get("tool"), e.get("call_id")) == identity
                 and (e.get("payload") or {}).get("feedback_sha256") == digest]
        check(f"{label} the changed result reached the next model request", later)
    return results


def read_json(path):
    """Parse a JSON file, or return None when it is absent or invalid."""
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def tool_sequence(trajectory):
    """Tool names the agent called, in order, from an ATIF trajectory (None without one)."""
    if not trajectory:
        return None
    return [call.get("function_name") for step in trajectory.get("steps", []) if step.get("source") == "agent"
            for call in step.get("tool_calls") or [] if call.get("function_name")]


def final_reply(trajectory):
    """The last agent message of an ATIF trajectory, as text ("" when there is none)."""
    steps = [step for step in (trajectory or {}).get("steps", []) if step.get("source") == "agent"]
    message = steps[-1].get("message") if steps else None
    if isinstance(message, list):
        message = "\n".join(part.get("text", "") for part in message if isinstance(part, dict))
    return (message or "").strip()


def seconds(timing):
    """Duration of one Harbor phase in seconds, or None."""
    if not timing or not timing.get("started_at") or not timing.get("finished_at"):
        return None
    return (datetime.fromisoformat(timing["finished_at"]) - datetime.fromisoformat(timing["started_at"])).total_seconds()


def completed_despite_exit(agent_dir, trajectory, result):
    """Confirm a normal terminal turn from OpenCode even if its CLI returned 1."""
    error = result.get("exception_info") or {}
    if error.get("exception_type") != "NonZeroAgentExitCodeError":
        return False
    receipt = read_json(agent_dir / COMPLETION_FILE)
    if not isinstance(receipt, dict) or not trajectory:
        return False
    at = receipt.get("idleAtMs")
    timing = result.get("agent_execution") or {}
    try:
        started = datetime.fromisoformat(timing["started_at"]).timestamp()
        finished = datetime.fromisoformat(timing["finished_at"]).timestamp()
    except (KeyError, TypeError, ValueError):
        return False
    return (receipt.get("sessionId") == trajectory.get("session_id") and bool(receipt.get("sessionId"))
            and receipt.get("outcome") == "succeeded" and receipt.get("finish") == "stop"
            and type(at) is int and started <= at / 1000 <= finished)


def xiaoo_has_final_response(agent_dir):
    """Check the terminal xiaoO CLI event without loading the whole stream."""
    try:
        with (agent_dir / "xiaoo.jsonl").open(encoding="utf-8") as stream:
            last = ""
            for line in stream:
                if line.strip():
                    last = line
        event = json.loads(last)
    except (OSError, ValueError):
        return False
    data = event.get("data") if isinstance(event, dict) else None
    reply = data.get("raw_reply") if isinstance(data, dict) and event.get("type") == "response" else None
    return isinstance(reply, str) and bool(reply.strip())


def hook_summary(agent_dir, rules, events, trial_name):
    """Derive strictness and intervention counts from the recorded events of one Trial."""
    count = lambda hook: sum(e.get("hook") == hook for e in events)
    failed = [{"check": name, "detail": detail} for name, ok, detail in check_trial(agent_dir, rules, trial_name=trial_name, events=events) if not ok]
    applied = {(e.get("payload") or {}).get("intervention_id"): (e.get("tool"), e.get("call_id"),
               (e.get("payload") or {}).get("feedback_sha256")) for e in events if e.get("hook") == "host.applied"}
    seen = {(e.get("tool"), e.get("call_id"), (e.get("payload") or {}).get("feedback_sha256"))
            for e in events if e.get("hook") == "model.feedback"}
    return {"strict": not failed,
            "decided": count("intervention.decided"), "applied": len(applied),
            "modelFeedbackConfirmed": sum(identity in seen for identity in applied.values()),
            "providerErrors": count("provider.error"), "failedChecks": failed}


def summarize(agent_dir, condition, rules):
    """Summarize one trial's evidence for the platform.

    Args:
        agent_dir: The trial's ``agent`` directory.
        condition: ``normal`` or the perturbation the trial ran.
        rules: agent-hook/v1 rules of the condition.
    Returns:
        ``{"contract", "condition", "rules", "strict", "decided", "applied", "modelFeedbackConfirmed",
        "providerErrors", "failedChecks", "tools", "complete", "agentSeconds"}``: the evidence,
        plus the inputs of the consistency metrics taken from the trial's
        ``result.json`` and ATIF trajectory.
    """
    agent_dir = Path(agent_dir)
    events = read_lines(agent_dir / "hooks.jsonl")
    result = read_json(agent_dir.parent / "result.json") or {}
    trajectory = read_json(agent_dir / "trajectory.json")
    tools = tool_sequence(trajectory)
    has_reply = bool(final_reply(trajectory))
    host = (events[0].get("payload") or {}).get("host") if events and events[0].get("hook") == "bridge.ready" else None
    # Native OTLP agents use the main Agent's hook events as the Trial's tool sequence.
    if host in {"xiaoo", "jiuwenswarm", "jiuwenswarm-enterprise"}:
        tools = [event["tool"] for event in events if event.get("hook") == "tool.before" and event.get("tool")]
    if host == "xiaoo":
        has_reply = xiaoo_has_final_response(agent_dir)
    elif host == "jiuwenswarm":
        receipt = read_json(agent_dir / JIUWEN_COMPLETION_FILE) or {}
        has_reply = receipt.get("outcome") == "succeeded" and bool(receipt.get("sessionId"))
    elif host == "jiuwenswarm-enterprise":
        receipt = read_json(agent_dir / "enterprise-session.json") or {}
        has_reply = bool(receipt.get("sessionId")) and (agent_dir / "enterprise-final.txt").is_file()
    return {"contract": CONTRACT, "condition": condition, "rules": rules,
            **hook_summary(agent_dir, rules, events, agent_dir.parent.name),
            "tools": tools,
            "complete": has_reply and not any(e.get("hook") == "watchdog.stopped" for e in events) and (
                not result.get("exception_info") or completed_despite_exit(agent_dir, trajectory, result)),
            "agentSeconds": seconds(result.get("agent_execution"))}
