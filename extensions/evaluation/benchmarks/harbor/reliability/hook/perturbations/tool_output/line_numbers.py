"""E5 line numbers (report console ID ``line-numbers``): every line gets ``"<n> | "`` in front.

Line breaks are kept, including a final newline.
"""
from ..base import Perturbation
from .common import text_method


def transform(text):
    """Number each line from 1; empty text is left alone."""
    if not text:
        return None
    trailing = text.endswith("\n")
    lines = (text[:-1] if trailing else text).split("\n")
    return "\n".join(f"{n} | {line}" for n, line in enumerate(lines, 1)) + ("\n" if trailing else "")


PERTURBATION = Perturbation("line-numbers", "tool.after", "tool.after.replace_output", text_method(transform),
    "E5 文字行号：每行前加“序号 | ”", cli=True)
