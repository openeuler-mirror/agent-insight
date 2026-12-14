"""Post-execution invalid JSON (report console ID ``invalid-result``): a valid JSON result becomes a broken fragment.

Only results that are a JSON object or array are replaced; plain text is skipped.
"""
from ..base import Perturbation
from ..tool_output.common import text_method
from ..tool_output.jsontext import is_json_document

FRAGMENT = '{"incomplete":'


def transform(text):
    """Replace a JSON document with the report's fixed incomplete fragment."""
    return FRAGMENT if is_json_document(text) else None


PERTURBATION = Perturbation("invalid-result", "tool.after", "tool.after.replace_output", text_method(transform),
    "执行后非法 JSON：有效 JSON 返回替换为固定的残缺片段", cli=True)
