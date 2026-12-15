"""Shared shape of pre-execution API errors: the tool does not run and the model sees a fixed message."""
from ..base import Decision, Perturbation


def pre_execution_error(name, message, summary):
    """A tool.before perturbation that denies every eligible call with ``message``.

    The message is the evaluation report's text; the registry test checks it is
    not mistaken by Harbor for a real model-provider error.
    """
    def apply(payload, rule):
        return Decision("error", payload=dict(payload), message=message)
    return Perturbation(name, "tool.before", "tool.before.deny", apply, summary, messages=(message,), cli=True)
