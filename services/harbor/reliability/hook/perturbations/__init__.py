"""Perturbation registry for the agent-hook/v1 runtime, grouped by the report's classes.

    prompt/       prompt tampering (P)
    api_error/    API runtime errors (F): before a tool runs, or breaking its result after it runs
    tool_output/  tool output tampering (E)

Each class folder declares ``LABEL`` and ``ROBUSTNESS``, the name of the
robustness metric the analysis generates for it. Each perturbation is one
module in its class folder defining ``PERTURBATION``,
an instance of :class:`Perturbation`, with its parameters fixed in the module.
Adding one means writing the module and listing it in that folder's
``MODULES``; the runtime, the planner, the CLI and the conformance check read
:data:`REGISTRY`.

Standard library only: this package runs inside arbitrary task images.
"""
from __future__ import annotations

from . import api_error, prompt, tool_output
from .base import CAPABILITIES, HOOK_POINTS, Decision, Perturbation

CLASSES = {"api_error": api_error, "tool_output": tool_output, "prompt": prompt}
REGISTRY = {module.PERTURBATION.name: module.PERTURBATION for group in CLASSES.values() for module in group.MODULES}
CLASS_OF = {module.PERTURBATION.name: name for name, group in CLASSES.items() for module in group.MODULES}

__all__ = ["CAPABILITIES", "CLASSES", "CLASS_OF", "HOOK_POINTS", "Decision", "Perturbation", "REGISTRY"]
