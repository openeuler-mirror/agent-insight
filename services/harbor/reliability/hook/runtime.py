"""Synchronous, host-independent Hook decisions with per-run mutable state.

Perturbation behavior lives in the ``perturbations`` registry; this module only
validates rules, samples, counts interventions and records evidence.
"""
from __future__ import annotations
import copy
import hashlib
import math
import threading

try:
    from .perturbations import REGISTRY
except ImportError:  # executed from the uploaded hook directory inside the container
    from perturbations import REGISTRY

CONTRACT = "agent-hook/v1"
BASE_FIELDS = {"method", "targets", "probability", "max_injections", "seed"}


def sha(text):
    """Fingerprint exact UTF-8 feedback without depending on a benchmark package."""
    return hashlib.sha256(text.encode()).hexdigest()


def validate_rule(rule):
    """Reject unknown methods or fields and invalid probabilities, budgets, targets or seeds."""
    perturbation = REGISTRY.get(rule.get("method"))
    if perturbation is None or set(rule) - BASE_FIELDS - set(perturbation.params):
        raise ValueError("Unknown Hook method or rule field")
    p = rule.get("probability", 1.0)
    if type(p) not in (float, int) or not math.isfinite(p) or not 0 <= p <= 1:
        raise ValueError("Hook probability must be between zero and one")
    limit = rule.get("max_injections", 1)
    if type(limit) is not int or limit < 1:
        raise ValueError("max_injections must be a positive integer")
    targets = rule.get("targets", [])
    if not isinstance(targets, list) or not all(isinstance(v,str) for v in targets):
        raise ValueError("Hook targets must be tool names")
    if type(rule.get("seed", 0)) is not int:
        raise ValueError("Hook seed must be an integer")
    perturbation.validate(rule)


def validate_feedback_limit(limit):
    """Accept None or {"bytes": positive int, "lines": positive int}."""
    if limit is None:
        return
    if (not isinstance(limit, dict) or set(limit) != {"bytes", "lines"}
            or any(type(limit[key]) is not int or limit[key] < 1 for key in limit)):
        raise ValueError("feedback_limit must give positive integer bytes and lines")


def oversize(result, limit):
    """Measured size of a replacement the host would truncate before the model reads it, else None."""
    text = (result.payload or {}).get("text") if result.action == "replace" and isinstance(result.payload, dict) else None
    if limit is None or not isinstance(text, str):
        return None
    size = {"bytes": len(text.encode()), "lines": len(text.split("\n"))}
    return size if size["bytes"] > limit["bytes"] or size["lines"] > limit["lines"] else None


class HookRuntime:
    """Reuse rule code while isolating decisions, counters and evidence by run identity.

    ``feedback_limit`` is the host's tool-result limit. A replacement larger than it would be cut
    by the host before the model reads it, so it is not applied: the call is recorded as
    ``intervention.skipped`` and the intervention moves on to the next eligible call.
    """
    def __init__(self, run_id, rules=(), sink=None, feedback_limit=None):
        self.run_id = run_id
        self.rules = copy.deepcopy(list(rules))
        for rule in self.rules:
            validate_rule(rule)
        validate_feedback_limit(feedback_limit)
        self.feedback_limit = copy.deepcopy(feedback_limit)
        self.sink = sink or (lambda event: None)
        self.counts = [0] * len(self.rules)
        self.sequence = 0
        self.decisions = {}
        self.applications = {}
        self.lock = threading.RLock()

    def _emit(self, hook, **fields):
        """Emit monotonic event order with stable host-independent identity."""
        self.sequence += 1
        self.sink({"contract": CONTRACT, "run_id": self.run_id,
                   "sequence": self.sequence, "hook": hook, **fields})

    def dispatch(self, event):
        """Evaluate one event and return a decision; the host must report application."""
        with self.lock:
            hook, tool, call_id = event.get("hook"), event.get("tool"), event.get("call_id")
            payload = event.get("payload", {})
            if not isinstance(hook,str) or not isinstance(payload,dict):
                raise ValueError("Hook event requires a name and object payload")
            if hook == "host.applied":
                key = payload.get("intervention_id")
                if key not in self.decisions:
                    raise ValueError("Unknown intervention application")
                source = self.decisions[key]
                if source["call_id"] != call_id or source["tool"] != tool:
                    raise ValueError("Application identity mismatch")
                self.applications[key] = {"call_id":call_id,"tool":tool,
                    "feedback_sha256":payload.get("feedback_sha256"), "model_feedback_confirmed":False}
            elif hook == "model.feedback":
                for item in self.applications.values():
                    if (item["call_id"] == call_id and item["tool"] == tool
                            and item["feedback_sha256"] and item["feedback_sha256"] == payload.get("feedback_sha256")):
                        item["model_feedback_confirmed"] = True
            self._emit(hook, tool=tool, call_id=call_id, payload=copy.deepcopy(payload))
            decision = {"action":"continue"}
            for index,rule in enumerate(self.rules):
                perturbation = REGISTRY[rule["method"]]
                if hook != perturbation.hook or self.counts[index] >= rule.get("max_injections",1):
                    continue
                if rule.get("targets") and tool not in rule["targets"]:
                    continue
                token = f"{rule.get('seed',0)}:{self.run_id}:{index}:{call_id}:{self.sequence}"
                sample = int(sha(token)[:16],16) / 2**64
                if sample >= rule.get("probability",1.0):
                    continue
                result = perturbation.apply(copy.deepcopy(payload), rule)
                if result is None:
                    continue
                measured = oversize(result, self.feedback_limit)
                if measured:
                    # The host would truncate it, so the model could not read the change: try a later call.
                    self._emit("intervention.skipped", tool=tool, call_id=call_id, payload={
                        "method": perturbation.name, "reason": "exceeds_host_feedback_limit",
                        "size": measured, "limit": copy.deepcopy(self.feedback_limit)})
                    continue
                self.counts[index] += 1
                key = f"{self.run_id}:intervention:{index}:{self.counts[index]}"
                decision = {"action": result.action, "payload": result.payload,
                            "intervention_id": key, "method": perturbation.name}
                if result.message is not None:
                    decision["message"] = result.message
                self.decisions[key] = {"call_id":call_id,"tool":tool,"decision":copy.deepcopy(decision)}
                self._emit("intervention.decided", tool=tool, call_id=call_id, decision=decision)
                # One decision per hook; ordering is explicit rather than implicit composition.
                break
            return decision

    def summary(self):
        """Distinguish selected decisions, host applications and observable feedback."""
        with self.lock:
            return {"contract":CONTRACT, "decided":len(self.decisions),
                    "applied":len(self.applications),
                    "model_feedback_confirmed":sum(v["model_feedback_confirmed"] for v in self.applications.values()),
                    "scope":"host_hook_only; not_remote_model_attention_or_recovery"}
