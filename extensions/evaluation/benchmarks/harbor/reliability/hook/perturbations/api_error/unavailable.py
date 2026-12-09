"""F2 temporary tool unavailability (report console ID ``unavailable``): the tool does not run; the report's feedback text is returned."""
from .common import pre_execution_error

MESSAGE = "Temporary tool service unavailable. This request did not execute; retry or use another method."
PERTURBATION = pre_execution_error("unavailable", MESSAGE, "F2 暂时不可用：工具执行前报错，不执行")
