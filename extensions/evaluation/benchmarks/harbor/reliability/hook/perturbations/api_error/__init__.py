"""API runtime errors (report class F): a tool call fails before it runs, or its result breaks after it runs.

Before execution (tool.before, the tool does not run): F2 unavailable,
F3 service-error, F4 internal-error, F7 connection-reset, F8 authorization,
plus tool-timeout. F1 rate-limit, F5 synthetic-timeout and F6 connection-error
are not provided: their report texts match Harbor's provider-error patterns
and would invalidate the grade.

After execution (tool.after, the call stays successful): empty-result,
invalid-result, truncated-result.
"""
from . import (authorization, connection_reset, empty_result, internal_error, invalid_result, service_error,
    tool_timeout, truncated_result, unavailable)

LABEL = "api 运行异常"
# Robustness metric this class produces (the analysis generates one metric per class).
ROBUSTNESS = "FAULT"
MODULES = (tool_timeout, unavailable, service_error, internal_error, connection_reset, authorization,
    empty_result, invalid_result, truncated_result)
