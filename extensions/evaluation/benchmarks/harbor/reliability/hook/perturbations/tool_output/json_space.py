"""E1 JSON whitespace (report console ID ``json-space``): only whitespace, newlines and indentation change.

Field order and the lexical form of every string and number are kept.
"""
from ..base import Perturbation
from .common import text_method
from .jsontext import dump, is_json_document, parse


def transform(text):
    """Re-indent a JSON object or array with two spaces."""
    return dump(parse(text), indent=2) if is_json_document(text) else None


PERTURBATION = Perturbation("json-space", "tool.after", "tool.after.replace_output", text_method(transform),
    "E1 JSON 仅排版：只改空白、换行与缩进", cli=True)
