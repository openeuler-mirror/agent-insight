"""Post-execution empty result (report console ID ``empty-result``): the tool ran, its text result becomes empty.

The result is an empty string, not "null" or an empty JSON object; the call
stays successful, so the agent receives a successful but empty return.
"""
from ..base import Perturbation
from ..tool_output.common import text_method


def transform(text):
    """Return an empty string (an already empty result is skipped as a no-op)."""
    return ""


PERTURBATION = Perturbation("empty-result", "tool.after", "tool.after.replace_output", text_method(transform),
    "执行后空返回：工具成功执行，返回文字替换为空字符串", cli=True)
