"""F3 HTTP 503 service error (report console ID ``service-error``): the tool does not run; the report's feedback text is returned."""
from .common import pre_execution_error

MESSAGE = "HTTP 503 Service Unavailable. This tool request did not execute; retry or use another method."
PERTURBATION = pre_execution_error("service-error", MESSAGE, "F3 503 服务错误：工具执行前报错，不执行")
