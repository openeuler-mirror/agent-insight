"""Contract every perturbation module implements."""
from __future__ import annotations

# Events a bridge can emit and a perturbation can act on.
HOOK_POINTS = {"tool.before", "tool.after", "prompt.before"}

# Bridge capabilities a perturbation may require. Agents declare which they have.
CAPABILITIES = {
    "tool.before.deny": "Stop a tool call before it runs and return an error message to the model",
    "tool.after.replace_output": "Replace a successful tool call's text result before the model sees it",
    "prompt.replace": "Replace the prompt text before it reaches the model",
    "model.feedback": "Report the tool results contained in each outgoing model request (evidence, not a perturbation)",
}


class Decision:
    """What the runtime tells the bridge to do with one event.

    Args:
        action: ``"replace"`` (use ``payload``) or ``"error"`` (fail the call with ``message``).
        payload: Replacement event payload for ``"replace"``.
        message: Error text shown to the model for ``"error"``.
    """

    def __init__(self, action, payload=None, message=None):
        if action not in ("replace", "error"):
            raise ValueError("Decision action must be replace or error")
        self.action, self.payload, self.message = action, payload, message


class Perturbation:
    """One perturbation method.

    Args:
        name: Method name used in rules and as the CLI condition name.
        hook: Event it acts on, one of :data:`HOOK_POINTS`.
        requires: Bridge capability it needs, one of :data:`CAPABILITIES`.
        apply: ``apply(payload, rule) -> Decision | None``; ``None`` means "not applicable, do not count".
        summary: One line describing what it simulates.
        messages: Every text it can inject into the model's view; checked against Harbor's error patterns.
        params: Extra rule fields it requires, mapped to a validator ``value -> bool``; prefer fixing parameters in the module.
        cli: Whether ``reliability run --conditions`` offers it.
    """

    def __init__(self, name, hook, requires, apply, summary, messages=(), params=None, cli=False):
        if hook not in HOOK_POINTS or requires not in CAPABILITIES:
            raise ValueError(f"Perturbation {name}: unknown hook point or capability")
        self.name, self.hook, self.requires, self.apply = name, hook, requires, apply
        self.summary, self.messages, self.params, self.cli = summary, tuple(messages), dict(params or {}), cli

    def validate(self, rule):
        """Reject missing or malformed method-specific rule fields."""
        for field, check in self.params.items():
            if field not in rule or not check(rule[field]):
                raise ValueError(f"Perturbation {self.name} requires a valid '{field}' field")
