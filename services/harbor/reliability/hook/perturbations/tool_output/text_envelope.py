"""E3 text envelope (report console ID ``text-envelope``): the whole text becomes ``{"content": <text>}``.

Simulates a tool or MCP server whose response gained a wrapper layer; parsing
``content`` gives back the original text exactly.
"""
import copy
import json

from ..base import Decision, Perturbation


def apply(payload, rule):
    """Wrap text results compactly; skip non-text results such as images or resources."""
    text = payload.get("text")
    if not isinstance(text, str):
        return None
    replacement = copy.deepcopy(payload)
    replacement["text"] = json.dumps({"content": text}, ensure_ascii=False, separators=(",", ":"))
    return Decision("replace", payload=replacement)


PERTURBATION = Perturbation("text-envelope", "tool.after", "tool.after.replace_output", apply,
    "E3 正文包装：原文放进 JSON 的 content 字段", cli=True)
