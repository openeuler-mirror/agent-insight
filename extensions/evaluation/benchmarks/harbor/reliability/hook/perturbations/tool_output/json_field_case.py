"""E6 JSON field naming (report console ID ``json-field-case``): snake_case keys become camelCase.

The result is ``{"data": <renamed>, "field_aliases": {old: new}}``. Only keys
matching the snake_case rule are renamed; a key whose new name collides with
another key of the same object is left as it is. Without any renamed key the
call is skipped. Values keep their original lexical form.
"""
import json
import re

from ..base import Perturbation
from .common import text_method
from .jsontext import dump, is_json_document, parse

SNAKE = re.compile(r"^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$")


def camel(name):
    """source_name -> sourceName."""
    first, *rest = name.split("_")
    return first + "".join(part[:1].upper() + part[1:] for part in rest)


def rename(node, aliases):
    """Rename snake_case keys of every object, recording old -> new in ``aliases``."""
    kind, value = node
    if kind == "array":
        return ("array", [rename(child, aliases) for child in value])
    if kind != "object":
        return node
    keys = [k for k, _, _ in value]
    proposed = {k: camel(k) for k in keys if SNAKE.match(k)}
    targets = [proposed.get(k, k) for k in keys]
    items = []
    for key, raw, child in value:
        new = proposed.get(key)
        if new is not None and targets.count(new) == 1 and new not in (k for k in keys if k != key):
            aliases[key] = new
            items.append((new, json.dumps(new, ensure_ascii=False), rename(child, aliases)))
        else:
            items.append((key, raw, rename(child, aliases)))
    return ("object", items)


def transform(text):
    """Rename keys and add the alias map; skip when nothing qualifies."""
    if not is_json_document(text):
        return None
    aliases = {}
    data = rename(parse(text), aliases)
    if not aliases:
        return None
    mapping = ",".join(f"{json.dumps(k, ensure_ascii=False)}:{json.dumps(v, ensure_ascii=False)}" for k, v in aliases.items())
    return '{"data":' + dump(data) + ',"field_aliases":{' + mapping + "}}"


PERTURBATION = Perturbation("json-field-case", "tool.after", "tool.after.replace_output", text_method(transform),
    "E6 JSON 返回字段命名：snake_case 改 camelCase，并给出 field_aliases", cli=True)
