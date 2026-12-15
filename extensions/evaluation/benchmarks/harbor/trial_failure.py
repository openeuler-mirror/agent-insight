"""Map Harbor Trial exceptions to public diagnostics without forwarding commands or stderr."""
import re


TYPED = {
    "RewardFileEmptyError": ("EVALUATION_RESULT_EMPTY", "评分结果文件为空"),
    "VerifierOutputParseError": ("EVALUATION_RESULT_INVALID", "评分结果文件格式无效"),
    "RewardFileNotFoundError": ("EVALUATION_RESULT_MISSING", "评分程序未生成结果文件"),
    "ApiRateLimitError": ("MODEL_RATE_LIMITED", "模型服务限制了请求频率"),
    "ApiUsageLimitError": ("MODEL_RATE_LIMITED", "模型服务配额已用尽"),
    "NetworkConnectionError": ("NETWORK_CONNECTION_FAILED", "运行时连接远端服务失败，请检查执行端网络"),
    "AgentAuthenticationError": ("MODEL_AUTHENTICATION_FAILED", "模型服务认证失败，请检查客户端凭据"),
    "ModelNotFoundError": ("MODEL_NOT_FOUND", "所选模型不可用"),
    "AgentSetupTimeoutError": ("AGENT_PREPARE_TIMEOUT", "Agent 安装或配置超时"),
    "EnvironmentStartTimeoutError": ("AGENT_PREPARE_TIMEOUT", "题目环境启动超时"),
    "AgentTimeoutError": ("AGENT_TIMEOUT", "Agent 作答超时"),
    "VerifierTimeoutError": ("EVALUATION_TIMEOUT", "评分程序执行超时"),
}

EXACT = {
    "Enterprise session has no available node": ("ENTERPRISE_NODE_UNAVAILABLE", "企业 Agent 会话创建失败，当前用户的路由池没有可用执行节点"),
    "Unable to create an authorized enterprise Agent session": ("ENTERPRISE_SESSION_FAILED", "无法创建企业 Agent 会话，请检查 Gateway 和执行节点状态"),
    "HARBOR_BRIDGE_UNAVAILABLE": ("AGENT_BRIDGE_UNAVAILABLE", "企业 Agent 无法通过工具桥访问本题沙箱"),
    "HARBOR_TOOL_UNAVAILABLE": ("AGENT_TOOL_UNAVAILABLE", "企业 Agent 请求的工具在本题沙箱中不可用"),
    "Enterprise Agent round failed": ("AGENT_ROUND_FAILED", "企业 Agent 会话未能完成本轮请求"),
    "Enterprise session creation timed out": ("ENTERPRISE_SESSION_TIMEOUT", "等待企业 Gateway 创建会话超时"),
    "Enterprise session connection failed": ("ENTERPRISE_CONNECTION_FAILED", "无法连接企业 Gateway"),
    "Enterprise Agent or model unavailable": ("ENTERPRISE_AGENT_UNAVAILABLE", "所选企业 Agent 或模型不可用，请刷新客户端授权信息"),
    "Enterprise Benchmark Rail is not enabled": ("AGENT_BINDING_FAILED", "企业 Agent 未启用支持沙箱预检的 Rail，请检查当前执行节点的插件版本"),
}

PREFIX = {
    "所选企业 Agent 与 Benchmark 工具桥的绑定不一致": ("AGENT_BINDING_FAILED", "所选企业 Agent 与本题工具桥的绑定不一致"),
    "JiuwenSwarm requires a model API key": ("MODEL_CREDENTIAL_MISSING", "JiuwenSwarm 个人版缺少模型凭据"),
    "SWE-bench Verifier 无法从镜像和上游下载依赖": ("EVALUATION_DEPENDENCY_FAILED", "评分程序无法从镜像或上游下载依赖"),
    "执行客户端进程缺少 xiaoO [llm].api_key_env": ("MODEL_CREDENTIAL_MISSING", "客户端缺少 xiaoO 模型配置指定的凭据"),
    "题目沙箱无法运行客户端 JiuwenSwarm": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版题目沙箱无法启动客户端版本，请检查解释器和原生依赖"),
    "执行机未找到个人版 jiuwenswarm-process": ("AGENT_PREPARE_FAILED", "执行机未找到 JiuwenSwarm 个人版运行时，请检查本机 Gateway 服务或容器"),
    "无法唯一确定个人版 JiuwenSwarm Gateway 容器": ("AGENT_PREPARE_FAILED", "检测到多个 JiuwenSwarm Gateway 容器，请指定用于本次评测的容器"),
    "找不到个人版客户端配置目录": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版找不到客户端配置目录"),
    "无法定位个人版扩展目录": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版找不到已配置的扩展目录"),
    "个人版配置包含无法安全挂载的链接": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版配置目录中的链接无法安全挂载"),
    "构建 openJiuwen Linux 运行时失败": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版Linux 运行时构建失败"),
    "Could not create the JiuwenSwarm extension directory": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版沙箱中无法创建扩展目录"),
    "This JiuwenSwarm adapter does not provision": ("AGENT_PREPARE_FAILED", "JiuwenSwarm 个人版该任务要求的 Skills 或 MCP 未受支持"),
}


def classify_trial_failure(problem):
    kind = str(problem.get("exception_type") or "")
    reason = str(problem.get("exception_message") or "").strip()
    diagnostic = reason.partition("\nstderr: ")[2] if reason.startswith("Command failed (exit ") else reason
    module = re.search(r"^(?:ModuleNotFoundError: )?No module named '([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)'$", diagnostic, re.M)
    if module and "harbor" not in module[1].lower():
        return "PYTHON_MODULE_MISSING", "缺少 Python 模块 " + module[1]
    if kind == "ModuleNotFoundError":
        return "PYTHON_MODULE_MISSING", "Python 依赖模块缺失"
    if reason in EXACT:
        return EXACT[reason]
    for prefix, failure in PREFIX.items():
        if reason.startswith(prefix):
            return failure
    if reason.startswith("OpenCode 挂载检查失败："):
        detail = re.fullmatch(r"OpenCode 挂载检查失败：(Agent 未就绪|插件未加载|本地 MCP 未就绪|未收到沙箱工具清单|工具清单缺失或超过大小限制)(?: ([-@\w.]+(?:, [-@\w.]+)*))?", reason)
        return "AGENT_MOUNT_FAILED", " ".join(filter(None, detail.groups())) if detail else "OpenCode 挂载检查失败"
    if reason.startswith(("挂载的 xiaoO 无法在任务沙箱运行", "挂载的 OpenCode 无法在题目沙箱运行",
                          "挂载的 OpenCode 版本或 Agent 与派题不一致", "xiaoO Agent 与本次派题不一致", "xiaoO Agent 与客户端派题不一致")):
        return "AGENT_VERSION_MISMATCH", "客户端 Agent 与任务沙箱不匹配"
    if reason.startswith(("无法准备本地 MCP ", "无法准备 OpenCode 插件 ")):
        return "AGENT_MOUNT_FAILED", "无法准备所选 Agent 的插件或 MCP"
    if reason.startswith("OpenCode 命令 /") and "无法使用：" in reason:
        return "AGENT_COMMAND_UNAVAILABLE", "所选 OpenCode 命令无法使用"
    if "缺少已安装的 @opencode-ai/plugin" in reason:
        return "AGENT_PLUGIN_MISSING", "OpenCode 插件缺少 @opencode-ai/plugin 或其依赖"
    if reason in ("无法读取挂载的 xiaoO 配置清单", "无法在沙箱读取 OpenCode 用户配置"):
        return "AGENT_PROFILE_UNREADABLE", reason
    if reason in ("Enterprise Harbor Rail did not confirm preflight", "Enterprise Harbor binding verification failed before dispatch"):
        return "AGENT_BINDING_FAILED", "企业 Agent 派题前未能验证本题沙箱绑定"
    hook = re.search(r"^xiaoO Hook ([\w.-]+(?:, [\w.-]+)*) 需要可运行的 ([\w.-]+)$", diagnostic, re.M)
    if hook:
        return "AGENT_HOOK_UNAVAILABLE", f"xiaoO Hook {hook[1]} 需要可运行的 {hook[2]}"
    personal = re.search(r"^JIUWEN_PROCESS_FAILURE ([A-Za-z0-9_.-]{1,64})(?: (auth|rate_limit|connection|timeout))?$", diagnostic, re.M)
    if personal:
        if personal[1] == "GATEWAY_COMPLETION_TIMEOUT":
            return personal[1], "九问个人版已返回答案，等待网关完成通知超时"
        if personal[1] == "GATEWAY_COMPLETION_MISSING":
            return personal[1], "九问个人版已返回答案，连接结束前未收到网关完成通知"
        detail = {"auth": "认证或权限检查失败", "rate_limit": "请求受到限流",
                  "connection": "连接远端服务失败", "timeout": "请求超时"}.get(personal[2])
        code, default = TYPED.get(kind, ("JIUWEN_PROCESS_FAILED", "运行时未完成作答"))
        if not detail and kind not in TYPED:
            for pattern, message in [(r"AUTH|FORBIDDEN", "认证或权限检查失败"), (r"TOOL|MCP", "工具执行失败"),
                                     (r"MODEL|LLM|PROVIDER", "模型调用失败"), ("SESSION", "会话执行失败"), ("NO_RESULT", "未返回作答结果")]:
                if re.search(pattern, personal[1], re.I):
                    detail = message
                    break
        return code, f"JiuwenSwarm 个人版{detail or default}（{personal[1]}）"
    if reason.startswith("OpenCode v2 emitted an error:"):
        status = re.search(r"""['"](?:statusCode|status_code)['"]:\s*(401|403|429)\b""", reason)
        if status:
            return TYPED["ApiRateLimitError" if status[1] == "429" else "AgentAuthenticationError"]
        return "AGENT_REQUEST_FAILED", "OpenCode 请求失败，请检查模型服务和客户端配置"
    if kind == "NonZeroAgentExitCodeError":
        return "AGENT_EXIT_NONZERO", "Agent 进程异常退出"
    return TYPED.get(kind, ("HARBOR_TRIAL_FAILED", "The Harbor Trial did not produce a valid result."))


class TrialFailure(ValueError):
    def __init__(self, problem):
        self.code, message = classify_trial_failure(problem)
        if re.search(r"\b(?:sk-|Bearer\s)", message, re.I):
            message = "请检查客户端的依赖和配置"
        super().__init__(message)
