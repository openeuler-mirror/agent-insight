"""Lossless JSON re-expression for tool-output perturbations (not a perturbation itself).

Values keep their original lexical form: numbers and strings are copied from
the source text, never re-encoded, so 1.0 stays 1.0 and large integers keep all
digits. Only whitespace, key order or key names change, as each method says.
Standard library only.
"""
import json
import re

_SPACE = " \t\n\r"
_SCALAR = re.compile(r'-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null')


def is_json_document(text):
    """Whether ``text`` is an object or array JSON document (what the JSON methods act on)."""
    if not isinstance(text, str) or text.strip()[:1] not in ("{", "["):
        return False
    try:
        json.loads(text)
    except ValueError:
        return False
    return True


def parse(text):
    """Parse a valid JSON document into nodes that keep raw scalars.

    Nodes: ``("object", [(key, raw_key, node), ...])``, ``("array", [node, ...])``
    or ``("raw", text)`` for strings, numbers, booleans and null.
    """
    node, end = _value(text, _skip(text, 0))
    if _skip(text, end) != len(text):
        raise ValueError("Trailing data after JSON document")
    return node


def _skip(text, i):
    while i < len(text) and text[i] in _SPACE:
        i += 1
    return i


def _string(text, i):
    j = i + 1
    while text[j] != '"':
        j += 2 if text[j] == "\\" else 1
    return text[i:j + 1], j + 1


def _value(text, i):
    char = text[i]
    if char == "{":
        items, i = [], _skip(text, i + 1)
        if text[i] == "}":
            return ("object", items), i + 1
        while True:
            raw_key, i = _string(text, i)
            i = _skip(text, i) + 1  # ':'
            node, i = _value(text, _skip(text, i))
            items.append((json.loads(raw_key), raw_key, node))
            i = _skip(text, i)
            if text[i] == "}":
                return ("object", items), i + 1
            i = _skip(text, i + 1)
    if char == "[":
        items, i = [], _skip(text, i + 1)
        if text[i] == "]":
            return ("array", items), i + 1
        while True:
            node, i = _value(text, i)
            items.append(node)
            i = _skip(text, i)
            if text[i] == "]":
                return ("array", items), i + 1
            i = _skip(text, i + 1)
    if char == '"':
        raw, i = _string(text, i)
        return ("raw", raw), i
    match = _SCALAR.match(text, i)
    return ("raw", match.group()), match.end()


def dump(node, indent=None, level=0):
    """Serialize nodes; ``indent=None`` is compact (no spaces), otherwise pretty with ``": "``."""
    kind, value = node
    if kind == "raw":
        return value
    if not value:
        return "{}" if kind == "object" else "[]"
    if indent is None:
        parts = [f"{raw}:{dump(child)}" for _, raw, child in value] if kind == "object" else [dump(child) for child in value]
        return ("{%s}" if kind == "object" else "[%s]") % ",".join(parts)
    pad, inner = " " * (indent * level), " " * (indent * (level + 1))
    if kind == "object":
        parts = [f"{inner}{raw}: {dump(child, indent, level + 1)}" for _, raw, child in value]
    else:
        parts = [f"{inner}{dump(child, indent, level + 1)}" for child in value]
    opening, closing = ("{", "}") if kind == "object" else ("[", "]")
    return opening + "\n" + ",\n".join(parts) + "\n" + pad + closing
