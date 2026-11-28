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

普通用户沿用安装页的客户端 curl 命令。Rail 和工具桥由企业部署管理员统一维护。升级客户端、工具桥和 Rail 时，选择没有进行中评测的时段，完毕后再派题。重启工具桥会结束活动绑定。

**已有部署升级**。在能管理企业版集群和宿主机 systemd 的 Linux 机器上，从新版 Agent Insight 仓库执行以下命令。参数是企业版部署目录。

```bash
python3 scripts/install-jiuwen-enterprise.py /path/to/jiuwenswarm-enterprise
```

**首次安装**。准备好企业登录配置 `insight/client/jiuwen-enterprise.json`、已授权的 Agent ID，以及从 Worker 可达并转发到工具桥的私网入口。首次运行时另外指定这两个值。脚本会创建工具桥服务、独立凭据、Rail 配置和该 Agent 的执行客户端绑定。已部署的环境直接复用这些文件。

```bash
python3 scripts/install-jiuwen-enterprise.py /path/to/jiuwenswarm-enterprise \
  --agent-id "$AGENT_ID" --rail-url "$RAIL_URL"
```

命令适用于 systemd、Python 3.10+、Node.js 和 kubectl 已就绪的部署。默认使用部署目录的 `kubeconfig`、命名空间 `jiuwen`，以及宿主机与 AgentServer 共同挂载的 `data/jiuwenswarm-pvc`（Worker 内为 `/home/app/.jiuwenswarm`）。布局不同时可用 `--kubeconfig`、`--namespace`、`--shared-dir`、`--account` 指定位置。运行脚本的账号须有 systemd 管理权限，Worker 身份须能读取生成的私有配置与会话标记。工具桥默认监听 `127.0.0.1:18934`。异机执行客户端使用已有私有 HTTPS 入口；管理员将对应的 `harbor-enterprise.json` 私密配置分发到受信执行客户端。

看到 `Ready: bridge v2, Rail enabled` 表示工具桥协议、Gateway 扩展启用状态和各就绪 Worker 的插件文件、共享目录及桥接认证均已检查。可以重复执行原命令；相同版本跳过服务重启和插件导入。命令创建临时管理会话检查扩展，不发送模型请求。

在实际运行企业 Agent 的 AgentServer 环境执行 Insight 安装页生成的 JiuwenSwarm curl 命令，并在 AgentServer 启动后确认其能向 Insight 的 OTLP 入口发送 Span。链路跟踪列表展示原生 Trace。实验单题详情通过作答请求关联同一条 Trace。
