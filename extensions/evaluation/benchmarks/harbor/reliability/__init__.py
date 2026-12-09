"""Reliability perturbations for Harbor trials (agent-hook/v1).

A dispatched run may carry a ``reliability`` request: one condition (``normal``
or a perturbation name), the tools it targets and how many eligible calls it
perturbs. The agent then starts a per-trial hook service inside the task
container and loads a bridge into the Agent; the bridge asks the service before
and after each tool call, applies its decisions and reports the tool results the
model reads next. ``hooks.jsonl`` is the evidence, summarized per trial by
:mod:`reliability.evidence`.

    hook/        hook service, rule runtime and perturbation catalog (standard library only;
                 uploaded into the task container)
    opencode/    OpenCode v2 plugin bridge
    xiaoo/       xiaoO native hook bridge
    agents.py    Harbor agents with the hook service and bridge attached
    evidence.py  per-trial evidence checks and summary
"""
from __future__ import annotations

import hashlib
import json

from .hook.perturbations import CLASS_OF, CLASSES, REGISTRY

REMOTE_ROOT = "/opt/reliability"
XIAOO_PLUGIN = f"{REMOTE_ROOT}/xiaoo/plugin.json"

CONDITIONS = frozenset(name for name, perturbation in REGISTRY.items() if perturbation.cli)
# Robustness class (FAULT, STRUCT, ...) of every offered condition.
CONDITION_CLASS = {name: CLASSES[CLASS_OF[name]].ROBUSTNESS for name in CONDITIONS}
# The subtypes a reliability evaluation runs for each selected class.
DEFAULT_CONDITIONS = {"FAULT": ("tool-timeout", "empty-result"), "STRUCT": ("text-envelope", "line-numbers")}
DEFAULTS = {"baselineRepeats": 2, "perturbedRepeats": 1, "perturbTools": ["*"], "maxInjections": 1}
# Largest replacement result a perturbation may return, for every Agent. A longer one is skipped and the
# intervention moves on to the next eligible call: Agents cut long tool results before the model reads
# them (OpenCode 2.2.0 at 2000 lines / 50 KiB), so the changed text would not reach the model as written.
# Our own default, kept below known host limits rather than tracking each Agent's.
DEFAULT_FEEDBACK_LIMIT = {"bytes": 32 * 1024, "lines": 1000}


def catalog():
    """Describe the reliability catalog the platform offers and freezes.

    Returns:
        ``{"version", "classes", "conditions", "defaults"}``; ``version``
        fingerprints the classes, subtypes and defaults.
    """
    body = {
        "classes": [{"key": group.ROBUSTNESS, "label": group.LABEL, "defaults": list(DEFAULT_CONDITIONS[group.ROBUSTNESS])}
                    for group in CLASSES.values() if group.ROBUSTNESS in DEFAULT_CONDITIONS],
        "conditions": [{"name": name, "class": CONDITION_CLASS[name], "hook": REGISTRY[name].hook,
                        "summary": REGISTRY[name].summary} for name in sorted(CONDITIONS)],
        "defaults": DEFAULTS,
    }
    digest = hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return {"version": "sha256:" + digest, **body}


def condition_rules(condition, perturb_tools=("*",), max_injections=1):
    """Return the agent-hook/v1 rules of one condition (none for ``normal``).

    Injection starts at the first eligible call and continues on the following
    eligible calls until ``max_injections`` of them were perturbed; prompt
    tampering always changes the prompt once.

    Args:
        condition: ``normal`` or a name in :data:`CONDITIONS`.
        perturb_tools: Exact tool names, or ``("*",)`` for every eligible tool.
        max_injections: Eligible calls perturbed per trial, from the first one.
    Returns:
        A list with at most one rule.
    """
    if condition == "normal":
        return []
    if condition not in CONDITIONS:
        raise ValueError("Unknown reliability condition: " + str(condition))
    tools = list(perturb_tools)
    if not tools or not all(isinstance(tool, str) and tool for tool in tools) or ("*" in tools and tools != ["*"]):
        raise ValueError("perturb_tools must be exact tool names or ['*']")
    if type(max_injections) is not int or max_injections < 1:
        raise ValueError("max_injections must be a positive integer")
    if CLASS_OF[condition] == "prompt":
        max_injections = 1
    return [{"method": condition, "targets": [] if tools == ["*"] else tools, "probability": 1.0,
             "max_injections": max_injections, "seed": 0}]


def requested_rules(request):
    """Validate a dispatched ``reliability`` request and expand it into rules.

    Args:
        request: ``{"condition": str, "perturbTools": [str], "maxInjections": int}``
            with optional frozen slot fields ``repeat`` and ``catalogVersion``;
            only ``condition`` is required.
    Returns:
        ``(condition, rules)``.
    """
    if not isinstance(request, dict) or set(request) - {
        "condition", "perturbTools", "maxInjections", "repeat", "catalogVersion",
    }:
        raise ValueError("reliability request accepts condition, perturbTools and maxInjections")
    if "repeat" in request and (type(request["repeat"]) is not int or request["repeat"] < 1):
        raise ValueError("reliability repeat must be a positive integer")
    if "catalogVersion" in request and (not isinstance(request["catalogVersion"], str) or not request["catalogVersion"]):
        raise ValueError("reliability catalogVersion must be a non-empty string")
    condition = request.get("condition")
    return condition, condition_rules(condition, request.get("perturbTools", ["*"]), request.get("maxInjections", 1))
