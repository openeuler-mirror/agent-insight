---
title: "Benchmark 通用服务部署指南"
description: "介绍 Agent Insight、Agent 执行客户端和 Evaluator 的公共服务部署、互访配置与验收步骤，并提供各 Benchmark 的专属部署入口。"
keywords: ["Agent Insight", "Benchmark", "Evaluator", "服务部署", "环境验收"]
changefreq: monthly
---

# 准备 Harbor Benchmark 运行环境

| 运行位置 | 需要准备 | 承担的工作 |
| --- | --- | --- |
| Insight 平台 | Python 3.11 或以上、持久化数据目录，Hub 数据源还需 Harbor CLI | 导入并保存完整任务包、派发 Task、保存分数和证据 |
| 已接入的 Insight 客户端 | 可连接的 Docker、Python 3.12 或以上或可下载安装 Python 的 `uv`、所选模型的调用凭据 | 运行原包的 Agent 和 Verifier，上传结果 |

在执行机运行 Insight 页面生成的命令接入客户端。在实验向导配置作答并点击「下一步」后，客户端检查自己的 Benchmark 虚拟环境，确认 Harbor CLI 和 Python 导入的 Harbor 都是所需版本。环境缺失或检查失败时，客户端会在本地创建新的虚拟环境并安装固定版本，界面会显示准备进度。检查通过后自动继续，后续实验复用该环境。安装失败时按页面提示处理，再次点击「下一步」。客户端安装错误日志位于 `client/benchmark-runtime/setup.log`。

执行机需能获取原包要求的运行与评分镜像。通过手动配置的 Harbor CLI 执行时，可用实际运行服务的账号执行以下检查。

```sh
python3 -c 'import tomllib; from hashlib import file_digest'
harbor --version
harbor agents list --json
docker info
```

客户端与平台通过原有客户端控制与产物上传通道交互。安装或更新客户端后，在实验向导从客户端原有能力上报中选择在线主机、Agent 和模型。选好 Benchmark 题目后点击「下一步」，客户端检查 Docker、运行时及所选 Agent 的执行适配。平台保存模型标识，客户端在作答时读取模型地址和凭据。使用客户端级网关配置时，可在客户端进程环境中设置 `HARBOR_MODEL_BASE_URL` 和 `HARBOR_MODEL_API_KEY_NAME`，后者填写保存密钥的环境变量名。

选择客户端上报的 OpenCode Agent（如 `build`）时，需要客户端账号能运行已安装的 OpenCode v2、发现所选主 Agent，并能连接本地 Linux Docker。题目派发后，客户端按镜像架构准备 OpenCode。兼容的 Linux 程序直接挂载，跨平台时按版本和架构复用客户端缓存。没有缓存时从官方软件包源下载同版本构建。

用户配置的本地插件和 MCP 程序也在题目沙箱里启动。MCP 用原来的名称，工作目录跟随本题。沙箱需要有启动 MCP 所用的解释器或命令。软件包插件填写确切版本，Git 插件填写提交。运行时配置引用的环境变量应由客户端账号提供。模型地址与依赖来源需从沙箱可访问。当前挂载路径支持本地单容器 Linux Docker 和本地 MCP。

平台通过已有上传、完成回调接收客户端 Trial 的评分结果与证据。

## 公共下载源

执行客户端读取随安装包分发的 `config/benchmark/executor.yaml`。单台客户端可以用 `$AGENT_INSIGHT_HOME/config/executor.local.yaml` 覆盖对应字段。

| `mirrors.common` 字段 | 生效位置 |
| --- | --- |
| `pypiIndexUrl` | 宿主机安装 Harbor 和容器内 Verifier 通过 `PIP_INDEX_URL`、`UV_DEFAULT_INDEX` 下载 Python 包。默认使用阿里云 PyPI。 |
| `uvReleaseBaseUrl` | 可选。Verifier 内支持该变量的 uv 安装脚本通过 `UV_INSTALLER_GITHUB_BASE_URL` 获取 uv 程序。 |
| `pythonInstallMirror` | 可选。uv 通过 `UV_PYTHON_INSTALL_MIRROR` 获取对应版本和架构的 CPython。 |

旧版部署可以把 `client/harbor-verifier.json` 中的 PyPI 地址迁入客户端 YAML。空字符串表示沿用工具默认包源。Dockerfile、apt 和脚本中写死的 URL 使用各自的下载地址。

## 在任务沙箱运行 JiuwenSwarm

1. 启动个人版 JiuwenSwarm Gateway，更新 Insight 执行客户端，在 Harbor Benchmark 实验中选择 `jiuwenswarm` 和待测模型。客户端从个人版 Gateway 的 `models.list` 读取可用的 OpenAI 兼容或 Anthropic 模型。默认是本机 `ws://127.0.0.1:19000/ws`，可用 `AGENT_INSIGHT_JIUWEN_WS_URL` 指定本机 WS 或远程 WSS 地址。候选须提供唯一模型名、沙箱可访问的地址和可用的 API Key。登录赠送模型及 `exec:` 凭据引用需要在个人版中配置独立的 API Key 模型后才能用于 Harbor 作答。
2. 确保执行客户端的 PATH 能找到个人版 `jiuwenswarm-process`；使用本机容器部署时可通过 `AGENT_INSIGHT_JIUWEN_CONTAINER` 指定对应容器。个人版数据目录使用 `JIUWENSWARM_DATA_DIR` 或默认的 `~/.jiuwenswarm`。客户端读取实际安装的 `workswarm` 版本，在题目镜像中探测 Linux 虚拟环境。探测通过后只读挂载；需要兼容构建时，执行机用本地缓存提供相同版本的 Linux 运行时。首次构建需要 Docker BuildKit；固定配方以外的版本还需要 uv 和可访问的包索引。可用 `DOCKER_DEFAULT_PLATFORM` 指明目标架构。
3. 个人版在题目工作区用原生工具作答，并保留题目沙箱的 PATH。本地 stdio MCP 配置中的命令如果在 JiuwenSwarm 虚拟环境中存在，会继续通过绝对路径使用。随客户端打包的观测扩展将原生 Trace 写入本次执行日志，客户端完成上传后，可从单题执行记录查看。单题重跑会生成新的作答和链路。

## 配置 JiuwenSwarm 企业版 Harbor Agent

企业部署管理员在运行已授权 Agent 的 JiuwenSwarm 实例中，通过官方 Rail 扩展入口导入并启用 `services/harbor/enterprise_rail`。保留目录中的 `__init__.py`、`rail.py` 和 `bridge.py`。需要在实际执行会话的 Worker 上安装扩展。

1. 为这套部署准备一个私有状态目录和两个不同的随机凭据 `clientToken`、`railToken`。用权限为 `0600` 的 JSON 配置文件保存两个凭据，交给 `python3 -m enterprise_rail.bridge --state <状态目录> --credentials <凭据文件>`。从 Harbor 脚本目录启动，或将该目录加入 `PYTHONPATH`。默认监听本机 `18934` 端口。异机客户端通过私有 HTTPS 入口访问，部署时将请求转发到同一桥接服务。
2. Rail 通过 `INSIGHT_HARBOR_RAIL_CONFIG` 读取权限为 `0600` 的 JSON。默认路径为 `~/.jiuwenswarm/insight-harbor-rail.json`。设置 `state` 为桥接服务的状态目录，`url` 为 Rail 到桥接服务的地址，`railToken` 为对应凭据。运行同一 Agent 的 Worker 需要能读取该目录下的会话标记。桥接服务停止期间保留状态目录，防止已登记的评测会话被当成普通会话。
3. Insight 客户端沿用 `jiuwen-enterprise.json` 配置企业登录。另在客户端目录放置权限为 `0600` 的 `harbor-enterprise.json`，或通过 `AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG` 指定路径。填写桥接 `url`、`clientToken`、经企业授权发现取得的 `agentId`。用 `node scripts/jiuwen-enterprise-ws.cjs` 可查看本机账号发现的 Agent 和模型。配置中的 Agent 由这一客户端固定使用。
4. 刷新客户端能力，选择账号已授权且与工具桥配置一致的企业 Agent，再从它的模型列表中选择模型。环境准备会校验所选 Agent 与工具桥的绑定。任务预检通过后，客户端才发送题面。

部署时将桥接凭据发给受信任的执行客户端。凭据文件和桥接状态目录由部署进程管理，终止单次 Trial 后保留会话标记，待对应企业会话彻底清除后再清理标记。部署包含多个 Worker 时先验证每个 Worker 的 Rail 加载和标记读取。

在实际运行企业 Agent 的 AgentServer 环境执行 Insight 安装页生成的 JiuwenSwarm curl 命令，并在 AgentServer 启动后确认其能向 Insight 的 OTLP 入口发送 Span。链路跟踪列表展示原生 Trace。实验单题详情通过作答请求关联同一条 Trace。
