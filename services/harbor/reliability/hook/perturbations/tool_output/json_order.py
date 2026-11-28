"""E2 JSON field order (report console ID ``json-order``): object keys in descending key-name order, re-indented.

Array element order is kept. Unlike the report's historical implementation,
values keep their original lexical form (no re-serialization of numbers).
"""
from ..base import Perturbation
from .common import text_method
from .jsontext import dump, is_json_document, parse


def reorder(node):
    """Sort every object's keys by name, descending; recurse into arrays and objects."""
    kind, value = node
    if kind == "object":
        return ("object", sorted(((k, raw, reorder(child)) for k, raw, child in value), key=lambda item: item[0], reverse=True))
    if kind == "array":
        return ("array", [reorder(child) for child in value])
    return node


def transform(text):
    """Reverse-sort keys and re-indent; skip non-JSON text."""
    return dump(reorder(parse(text)), indent=2) if is_json_document(text) else None


PERTURBATION = Perturbation("json-order", "tool.after", "tool.after.replace_output", text_method(transform),
    "E2 JSON 字段顺序：对象字段按键名逆序排列并重新排版", cli=True)
