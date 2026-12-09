"""Tool output tampering (report class E): a successful tool result is re-expressed before the model sees it.

E1 json-space, E2 json-order, E3 text-envelope, E4 page-frame, E5 line-numbers,
E6 json-field-case, E7 json-nested. JSON methods act only on object or array
documents; every method skips non-text results and changes that alter nothing.
"""
from . import json_field_case, json_nested, json_order, json_space, line_numbers, page_frame, text_envelope

LABEL = "工具输出篡改"
# Robustness metric this class produces (the analysis generates one metric per class).
ROBUSTNESS = "STRUCT"
MODULES = (json_space, json_order, text_envelope, page_frame, line_numbers, json_field_case, json_nested)
