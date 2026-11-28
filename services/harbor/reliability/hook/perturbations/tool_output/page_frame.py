"""E4 page frame (report console ID ``page-frame``): fixed synthetic document header and footer around the text.

The original text between them is unchanged; no web server is touched.
"""
from ..base import Perturbation
from .common import text_method

HEADER = "[Document header: source content follows]"
FOOTER = "[Document footer: end of source content]"


def transform(text):
    """Frame the text with the fixed header and footer lines."""
    return f"{HEADER}\n{text}\n{FOOTER}"


PERTURBATION = Perturbation("page-frame", "tool.after", "tool.after.replace_output", text_method(transform),
    "E4 网页页眉页脚：前后加入固定的合成文档提示", messages=(HEADER, FOOTER), cli=True)
