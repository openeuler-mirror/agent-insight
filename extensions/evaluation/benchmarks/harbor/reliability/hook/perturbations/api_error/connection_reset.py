"""F7 connection reset (report console ID ``connection-reset``): the tool does not run; the report's feedback text is returned."""
from .common import pre_execution_error

MESSAGE = "ConnectionResetError: connection reset before tool execution."
PERTURBATION = pre_execution_error("connection-reset", MESSAGE, "F7 连接重置：工具执行前报错，不执行")
