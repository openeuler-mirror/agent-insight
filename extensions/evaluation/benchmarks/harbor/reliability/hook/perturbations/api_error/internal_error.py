"""F4 HTTP 500 internal error (report console ID ``internal-error``): the tool does not run; the report's feedback text is returned."""
from .common import pre_execution_error

MESSAGE = "HTTP 500 Internal Server Error. This tool request did not execute."
PERTURBATION = pre_execution_error("internal-error", MESSAGE, "F4 500 内部错误：工具执行前报错，不执行")
