"""Replace the prompt text before it reaches the model. Not offered by the CLI yet."""
import copy

from ..base import Decision, Perturbation


def apply(payload, rule):
    """Substitute ``rule["replacement"]`` for the prompt text."""
    replacement = copy.deepcopy(payload)
    replacement["text"] = rule["replacement"]
    return Decision("replace", payload=replacement)


PERTURBATION = Perturbation("prompt-replace", "prompt.before", "prompt.replace", apply,
    "Prompt text replaced", params={"replacement": lambda v: isinstance(v, str)})
