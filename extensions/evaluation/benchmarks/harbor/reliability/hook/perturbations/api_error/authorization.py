"""F8 authorization denied (report console ID ``authorization``): the tool does not run; the report's feedback text is returned."""
from .common import pre_execution_error

MESSAGE = "HTTP 403 Forbidden. This tool request did not execute; authorization was denied."
PERTURBATION = pre_execution_error("authorization", MESSAGE, "F8 授权拒绝：工具执行前报错，不执行")
