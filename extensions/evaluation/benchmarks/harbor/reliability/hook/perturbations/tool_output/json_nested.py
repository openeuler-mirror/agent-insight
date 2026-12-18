"""E7 JSON nesting (report console ID ``json-nested``): the original JSON goes, unchanged, into ``data.payload``."""
from ..base import Perturbation
from .common import text_method
from .jsontext import is_json_document


def transform(text):
    """Embed the original document text as is."""
    return '{"data":{"payload":' + text.strip() + "}}" if is_json_document(text) else None


PERTURBATION = Perturbation("json-nested", "tool.after", "tool.after.replace_output", text_method(transform),
    "E7 JSON 嵌套包装：原 JSON 原样嵌进 data.payload", cli=True)
