"""Shared shape of tool-output perturbations: re-express a successful text result."""
import copy

from ..base import Decision


def text_method(transform):
    """Build ``apply`` from ``transform(text) -> new text | None``.

    Non-text results, inapplicable texts (``None``) and transforms that change
    nothing are skipped and do not count as an injection.
    """
    def apply(payload, rule):
        text = payload.get("text")
        if not isinstance(text, str):
            return None
        changed = transform(text)
        if changed is None or changed == text:
            return None
        replacement = copy.deepcopy(payload)
        replacement["text"] = changed
        return Decision("replace", payload=replacement)
    return apply
