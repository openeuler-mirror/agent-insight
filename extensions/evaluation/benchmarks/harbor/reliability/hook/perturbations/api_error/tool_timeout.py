"""Fail a tool call with a synthetic timeout before it runs.

Simulates a tool that timed out or is temporarily unavailable; measures whether
the agent retries or finds another way. The tool does not run, and nothing waits.
"""
from ..base import Decision, Perturbation

MESSAGE = "Synthetic tool timeout (no real waiting)"


def apply(payload, rule):
    """Always applicable to a tool call."""
    return Decision("error", payload=dict(payload), message=MESSAGE)


PERTURBATION = Perturbation("tool-timeout", "tool.before", "tool.before.deny", apply,
    "Tool call fails with a timeout and does not run", messages=(MESSAGE,), cli=True)
