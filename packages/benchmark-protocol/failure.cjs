// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

const trialFailures = {
  RewardFileEmptyError: ['EVALUATION_RESULT_EMPTY', '评分结果文件为空'],
  VerifierOutputParseError: ['EVALUATION_RESULT_INVALID', '评分结果文件格式无效'],
  RewardFileNotFoundError: ['EVALUATION_RESULT_MISSING', '评分程序未生成结果文件'],
  ApiRateLimitError: ['MODEL_RATE_LIMITED', '模型服务限制了请求频率'],
  ApiUsageLimitError: ['MODEL_RATE_LIMITED', '模型服务配额已用尽'],
  NetworkConnectionError: ['NETWORK_CONNECTION_FAILED', '运行时连接远端服务失败，请检查执行端网络'],
  AgentAuthenticationError: ['MODEL_AUTHENTICATION_FAILED', '模型服务认证失败，请检查客户端凭据'],
  ModelNotFoundError: ['MODEL_NOT_FOUND', '所选模型不可用'],
  AgentSetupTimeoutError: ['AGENT_PREPARE_TIMEOUT', 'Agent 安装或配置超时'],
  EnvironmentStartTimeoutError: ['AGENT_PREPARE_TIMEOUT', '题目环境启动超时'],
  AgentTimeoutError: ['AGENT_TIMEOUT', 'Agent 作答超时'],
  VerifierTimeoutError: ['EVALUATION_TIMEOUT', '评分程序执行超时'],
}

function classifyFailure(kind, reason) {
  const typedFailure = Object.hasOwn(trialFailures, kind) ? trialFailures[kind] : null
  const diagnostic = reason.startsWith('Command failed (exit ') ? reason.match(/\nstderr: ([\s\S]*)$/)?.[1] || '' : reason
  const moduleName = /^(?:ModuleNotFoundError: )?No module named '([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)'$/m.exec(diagnostic)
  if (moduleName && !/harbor/i.test(moduleName[1])) return ['PYTHON_MODULE_MISSING', '缺少 Python 模块 ' + moduleName[1]]
  if (kind === 'ModuleNotFoundError') return ['PYTHON_MODULE_MISSING', 'Python 依赖模块缺失']
  if (reason.startsWith('所选企业 Agent 与 Benchmark 工具桥的绑定不一致')) return ['AGENT_BINDING_FAILED', '所选企业 Agent 与本题工具桥的绑定不一致']
  if (reason === 'Enterprise session has no available node') return ['ENTERPRISE_NODE_UNAVAILABLE', '企业 Agent 会话创建失败，当前用户的路由池没有可用执行节点']
  if (reason === 'Unable to create an authorized enterprise Agent session') return ['ENTERPRISE_SESSION_FAILED', '无法创建企业 Agent 会话，请检查 Gateway 和执行节点状态']
  if (reason === 'HARBOR_BRIDGE_UNAVAILABLE') return ['AGENT_BRIDGE_UNAVAILABLE', '企业 Agent 无法通过工具桥访问本题沙箱']
  if (reason === 'HARBOR_TOOL_UNAVAILABLE') return ['AGENT_TOOL_UNAVAILABLE', '企业 Agent 请求的工具在本题沙箱中不可用']
  if (reason === 'Enterprise Agent round failed') return ['AGENT_ROUND_FAILED', '企业 Agent 会话未能完成本轮请求']
  if (reason.startsWith('JiuwenSwarm requires a model API key')) return ['MODEL_CREDENTIAL_MISSING', 'JiuwenSwarm 个人版缺少模型凭据']
  const personalSetup = [
    ['题目沙箱无法运行客户端 JiuwenSwarm', '题目沙箱无法启动客户端版本，请检查解释器和原生依赖'],
    ['执行机未找到个人版 jiuwenswarm-process', '执行机未找到 jiuwenswarm-process 或对应的 Gateway 容器'],
    ['找不到个人版客户端配置目录', '找不到客户端配置目录'],
    ['无法定位个人版扩展目录', '找不到已配置的扩展目录'],
    ['个人版配置包含无法安全挂载的链接', '配置目录中的链接无法安全挂载'],
    ['构建 openJiuwen Linux 运行时失败', 'Linux 运行时构建失败'],
    ['Could not create the JiuwenSwarm extension directory', '沙箱中无法创建扩展目录'],
    ['This JiuwenSwarm adapter does not provision', '该任务要求的 Skills 或 MCP 未受支持'],
  ]
  for (const [prefix, detail] of personalSetup) {
    if (reason.startsWith(prefix)) return ['AGENT_PREPARE_FAILED', 'JiuwenSwarm 个人版' + detail]
  }
  if (reason.startsWith('挂载的 xiaoO 无法在任务沙箱运行') || reason.startsWith('挂载的 OpenCode 无法在题目沙箱运行')) {
    return ['AGENT_VERSION_MISMATCH', '挂载的 Agent 无法在题目沙箱启动或版本与客户端不一致']
  }
  if (/^OpenCode 挂载检查失败：/.test(reason)) {
    const detail = /^(?:OpenCode 挂载检查失败：)(Agent 未就绪|插件未加载|本地 MCP 未就绪|未收到沙箱工具清单|工具清单缺失或超过大小限制)(?: ([-@\w.]+(?:, [-@\w.]+)*))?$/.exec(reason)
    return ['AGENT_MOUNT_FAILED', detail ? detail.slice(1).filter(Boolean).join(' ') : 'OpenCode 挂载检查失败，请检查 Agent、插件和 MCP 配置']
  }
  if (/^OpenCode 命令 \/[\w:-]+ 无法使用：(目标文件不存在|目标文件无法解析|目标文件超出 OpenCode 配置目录|目标文件位于 OpenCode 配置的排除路径|链接目标必须是普通 Markdown 文件)$/.test(reason)) return ['AGENT_COMMAND_UNAVAILABLE', reason]
  if (/缺少已安装的 @opencode-ai\/plugin/.test(reason)) return ['AGENT_PLUGIN_MISSING', 'OpenCode 插件缺少 @opencode-ai/plugin 或其依赖']
  if (reason.startsWith('SWE-bench Verifier 无法从镜像和上游下载依赖')) return ['EVALUATION_DEPENDENCY_FAILED', '评分程序无法从镜像或上游下载依赖']
  const hook = /^xiaoO Hook ([\w.-]+(?:, [\w.-]+)*) 需要可运行的 ([\w.-]+)$/m.exec(diagnostic)
  if (hook) return ['AGENT_HOOK_UNAVAILABLE', 'xiaoO Hook ' + hook[1] + ' 需要可运行的 ' + hook[2]]
  const personal = /^JIUWEN_PROCESS_FAILURE ([A-Za-z0-9_.-]{1,64})(?: (auth|rate_limit|connection|timeout))?$/m.exec(diagnostic)
  if (personal) {
    const native = personal[1]
    const details = { auth: '请求被拒绝，请检查凭据和权限', rate_limit: '请求受到限流', connection: '连接远端服务失败', timeout: '请求超时' }
    let category = details[personal[2]] || typedFailure?.[1] || '运行时未完成作答'
    if (!personal[2] && !typedFailure) {
      if (/AUTH|FORBIDDEN/i.test(native)) category = '认证或权限检查失败'
      else if (/TOOL|MCP/i.test(native)) category = '工具执行失败'
      else if (/MODEL|LLM|PROVIDER/i.test(native)) category = '模型调用失败'
      else if (/SESSION/i.test(native)) category = '会话执行失败'
      else if (native === 'NO_RESULT') category = '运行时未返回作答结果'
    }
    return [typedFailure?.[0] || 'JIUWEN_PROCESS_FAILED', 'JiuwenSwarm 个人版' + category + '（' + native + '）']
  }
  if (typedFailure) return typedFailure
  if (reason === 'Enterprise session creation timed out') return ['ENTERPRISE_SESSION_TIMEOUT', '等待企业 Gateway 创建会话超时']
  if (reason === 'Enterprise session connection failed') return ['ENTERPRISE_CONNECTION_FAILED', '无法连接企业 Gateway']
  if (reason === 'Enterprise Agent or model unavailable') return ['ENTERPRISE_AGENT_UNAVAILABLE', '所选企业 Agent 或模型不可用，请刷新客户端授权信息']
  if (reason === 'Enterprise Benchmark Rail is not enabled') return ['AGENT_BINDING_FAILED', '企业 Agent 未启用支持沙箱预检的 Rail，请检查当前执行节点的插件版本']
  if (reason === 'Enterprise Harbor Rail did not confirm preflight' || reason === 'Enterprise Harbor binding verification failed before dispatch') return ['AGENT_BINDING_FAILED', '企业 Agent 派题前未能验证本题沙箱绑定']
  if (/^挂载的 OpenCode 版本或 Agent 与派题不一致|^xiaoO Agent 与(?:本次|客户端)派题不一致/.test(reason)) return ['AGENT_VERSION_MISMATCH', '客户端 Agent 与派题配置不一致，请刷新后重试']

  if (reason === '无法读取挂载的 xiaoO 配置清单' || reason === '无法在沙箱读取 OpenCode 用户配置') return ['AGENT_PROFILE_UNREADABLE', reason]
  if (reason.startsWith('无法准备本地 MCP ') || reason.startsWith('无法准备 OpenCode 插件 ')) {
    const match = /^(无法准备本地 MCP|无法准备 OpenCode 插件) ([\w.-]{1,80})：/.exec(reason)
    return ['AGENT_MOUNT_FAILED', match ? match[1] + ' ' + match[2] : '无法准备所选 Agent 的插件或 MCP']
  }
  if (reason.startsWith('执行客户端进程缺少 xiaoO [llm].api_key_env')) return ['MODEL_CREDENTIAL_MISSING', '客户端缺少 xiaoO 模型配置指定的凭据']
  if (reason.startsWith('OpenCode v2 emitted an error:')) {
    const status = /['"](?:statusCode|status_code)['"]:\s*(401|403|429)\b/.exec(reason)?.[1]
    if (status === '429') return trialFailures.ApiRateLimitError
    if (status === '401' || status === '403') return trialFailures.AgentAuthenticationError
    return ['AGENT_REQUEST_FAILED', 'OpenCode 报告请求失败，请检查模型服务和客户端配置']
  }
  if (kind === 'NonZeroAgentExitCodeError') {
    const exit = /^(?:Command failed \(exit |(?:OpenCode|xiaoO) exited with code )(-?\d+)/.exec(reason)
    return ['AGENT_EXIT_NONZERO', 'Agent 进程异常退出' + (exit ? '，退出码 ' + exit[1] : '')]
  }
  return null
}

function benchmarkDiagnostic(message, stage, exception) {
  const last = String(message || '').trimEnd().split('\n').pop().trim()
  const legacy = /^ValueError: Harbor trial incomplete: (\w+)$/.exec(last) || /^Harbor trial incomplete: (\w+)$/.exec(last)
  const python = /^([A-Za-z]\w*(?:Error|Exception)): (.*)$/.exec(last)
  const kind = exception?.exception_type || legacy?.[1] || python?.[1] || ''
  const reason = typeof exception?.exception_message === 'string' ? exception.exception_message.trim() : python?.[2] || last
  const result = classifyFailure(kind, reason)
  if (!result) return null
  const [code, detail] = result
  let label = stage === 'submission' ? '提交物无效' : '作答失败'
  if (stage === 'prepare' || ['AGENT_PREPARE_FAILED', 'AGENT_PREPARE_TIMEOUT', 'AGENT_MOUNT_FAILED', 'AGENT_VERSION_MISMATCH'].includes(code)) label = '准备执行环境失败'
  if (stage === 'evaluation' || code.startsWith('EVALUATION_')) label = '评分失败'
  if (/harbor|\b(?:sk-|Bearer\s)/i.test(detail)) return { code, message: label + '，请检查客户端的依赖和配置' }
  return { code, message: label + '：' + detail }
}

module.exports = { benchmarkDiagnostic }
