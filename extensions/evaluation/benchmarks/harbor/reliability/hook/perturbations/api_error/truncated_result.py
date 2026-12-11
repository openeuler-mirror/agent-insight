"""Post-execution truncation (report console ID ``truncated-result``): only the first half of the text is returned.

The keep ratio is fixed at 0.5 as in the report (ABCDEFGHIJ -> ABCDE); the call stays successful.
"""
from ..base import Perturbation
from ..tool_output.common import text_method

KEEP_RATIO = 0.5


def transform(text):
    """Keep the first floor(len * 0.5) characters; shorter than two characters is skipped (it would be empty-result)."""
    if len(text) < 2:
        return None
    return text[:int(len(text) * KEEP_RATIO)]


PERTURBATION = Perturbation("truncated-result", "tool.after", "tool.after.replace_output", text_method(transform),
    "执行后返回截断：只保留前一半字符", cli=True)
