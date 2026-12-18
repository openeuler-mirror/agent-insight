# Agent Insight 采集器性能压测操作手册

在运行 Agent 的机器上执行 [collector_performance.py](collector_performance.py)，比较同一批任务在**未加载采集器**和**加载采集器并完整上报**时的平均执行时延、平均 CPU 使用率、峰值内存使用率和磁盘新增占用率。结果写入本地报告。平台的「运行观测 → 链路追踪」用于核对上报数据，无需在网页上创建实验。

**第一次使用 OpenCode**，在同一终端依次[准备环境](#2-准备运行环境)、[配置平台和个人 Key](#3-配置平台个人凭据和插件路径)、[检测框架](#4-检查框架支持范围)、[运行快速验证](#51-快速验证)。确认上报成功后再加压。

| 我想做什么 | 查看章节 |
|---|---|
| 选择测试模式、调整并发和子任务 | [运行示例](#5-执行压测) · [参数表](#6-命令行参数详解) |
| 检查是否成功、读懂数字 | [日志和平台验证](#7-检查日志报告和平台数据) · [指标口径](#8-解读性能指标) |
| 处理失败、复现压力测试 | [常见问题](#9-常见问题与排查顺序) · [完整复测示例](#10-完整复测示例) |
| 使用真实模型、事件回放或外部驱动 | [高级用法](#11-高级用法) |

## 1. 先了解测量范围

| 组别 | 运行方式 | 预期上报 |
|---|---|---|
| 未加载 `baseline` | 在隔离的 HOME、配置目录、缓存和工作区启动任务，不注入采集器 | 0 次 |
| 完整上报 `full` | 使用同样的任务输入和模型行为，加载采集器，发送真实遥测 | 主信号非空，请求全部确认 |

每轮两组依次执行，下一轮调换顺序，降低缓存和启动顺序对结果的影响。每组内部按指定并发数启动主任务。脚本还会建立本机回环中转，使用每个任务独立的临时 Key 校验上报，再用个人上报 Key 转发到平台的 `default` 项目。

- 默认使用本地受控模型响应。OpenCode 实际启动 CLI、调用工具并委派子任务，任务难度来自文件依赖、上下文和并发。测量结果只代表相应负载下的采集开销。
- 计量范围为用户侧受监控的进程。脚本自身、模型模拟器、平台服务和独立运行的数据库不计入 CPU 和内存。
- **预热和快速验证也会写入平台。** 建议使用专用普通账号和测试实例。比较多个版本时固定框架、插件版本、机器、并发、模型和采样间隔。关闭其他高负载任务。

## 2. 准备运行环境

### 2.1 确认目录和依赖

以下示例适用 macOS、Linux 的 Bash 或 Zsh。打开仓库所在目录的终端。如果已在仓库的任意子目录中，执行下列命令回到根目录。

```bash
cd "$(git rev-parse --show-toplevel)"
ls tools/collector_performance/collector_performance.py tools/collector_performance/collector_performance.json
python3 --version
python3 -B tools/collector_performance/collector_performance.py --help
```

看到脚本、配置文件以及中文帮助后继续。请保留整个仓库，脚本会加载同目录的 [框架适配](collector_targets.py)、[任务执行](collector_workload.py)、[回放程序](collector_replay.mjs) 和所选框架的运行时文件。

| 依赖 | 用途与检查方式 |
|---|---|
| Python | 推荐 3.12，脚本使用 POSIX 文件锁。`--help`、`--list-frameworks` 和 `--detect` 只需标准库 |
| `psutil` | 监控进程树、CPU 与内存。执行压测时需要 |
| `opentelemetry-proto` | 解析 Protobuf 上报。建议与 `psutil` 一起安装，避免切换框架时缺失 |
| Node.js 和框架 CLI / SDK | 根据第 4 节选择。OpenCode 示例使用 Node.js 22 和 OpenCode 2.4.5 |
| 可访问的 Agent Insight 平台 | 登录、获取个人上报 Key 并接收测试数据。可与框架在同一机器，也可远程部署 |

### 2.2 安装依赖或复用已有环境

**首次运行**，可在仓库外创建独立虚拟环境。已有可用环境的用户直接激活自己的环境，跳过创建和安装。

```bash
python3 -m venv "$HOME/.venvs/agent-insight-bench"
source "$HOME/.venvs/agent-insight-bench/bin/activate"
python3 -m pip install psutil opentelemetry-proto
```

**以后打开新终端**，只需激活已有环境并检查依赖。自定义环境请替换第一行路径。

```bash
source "$HOME/.venvs/agent-insight-bench/bin/activate"
python3 -c 'import sys, psutil, opentelemetry.proto; print(sys.executable, psutil.__version__)'
```

输出应包含当前解释器路径和 psutil 版本。若希望使用 `uv` 临时提供 Python 依赖，也可在完成第 3 节后使用下列命令替代第 5 节的快速验证。首次运行可能需要下载依赖。

```bash
uv run --python 3.12 --with psutil --with opentelemetry-proto \
  python -B tools/collector_performance/collector_performance.py --framework opencode --profile quick --interval 50 --quiet 1
```

### 2.3 确认平台与插件

1. 用**测试数据所属账号**在浏览器打开自己的平台，输入用户名、密码登录。如果无法登录，先联系部署管理员确认实例和账号。
2. 打开「配置 → 客户端安装」，选择 Agent 所在机器的系统和 OpenCode。尚未安装时，按[客户端安装指南](../../docs/zh/how-to/platform/client-install.md)在该机器执行页面给出的完整安装命令。命令含凭据，不要转发。已经装好插件可直接检查。
3. 重启 OpenCode，发起一个新会话，回到「运行观测 → 链路追踪」确认能看到该账号的任务。压测时脚本会单独启动框架，无需手动保持这个会话运行。
4. 在同一账号的「客户端安装」页找到**个人上报 Key**，第 3 节需要粘贴它。

## 3. 配置平台、个人凭据和插件路径

### 3.1 设置两个必填环境变量

| 变量 | 如何填写 | 示例或识别方法 |
|---|---|---|
| `AGENT_INSIGHT_PLATFORM_URL` | 浏览器访问平台的源地址，包含协议、主机和非默认端口。去掉 `/login`、`/trace`、OTLP 路径、查询参数和片段 | 本地试点 `http://127.0.0.1:14611`，远程示例 `https://insight.example.com` |
| `AGENT_INSIGHT_CAPTURE_TOKEN` | 当前账号的个人上报 Key。独立账号模式下以 `aic1_` 开头 | 从安装页复制，与 OpenCode 安装时写入客户端的 `AGENT_INSIGHT_API_KEY` 用途相同 |

**使用你实际登录的地址。** 例如浏览器打开 `http://127.0.0.1:14611/trace`，就填下面的地址。本机试点的 `14611` 是 Web 入口，会转发上报请求。`14610` 是该实例的后端直连端口。其他部署按实际 Web 地址填写。脚本只允许回环主机使用 HTTP，在其他机器上运行时使用可访问的 HTTPS 地址。`127.0.0.1` 总是指执行脚本的机器。

```bash
export AGENT_INSIGHT_PLATFORM_URL=http://127.0.0.1:14611
curl -fsS "$AGENT_INSIGHT_PLATFORM_URL/v1/auth/login-mode"
```

本地账号部署应返回 `{"mode":"standalone"}`。此请求只检查入口和登录模式，个人 Key 需通过快速测试验证。

下列命令会等待输入。粘贴个人 Key 后按回车，输入过程中终端不回显。不要打开 shell 的命令跟踪，也不要把 Key 写入仓库、脚本或报告。

```bash
printf '请粘贴个人上报 Key 并按回车 '
IFS= read -rs AGENT_INSIGHT_CAPTURE_TOKEN
printf '\n'
export AGENT_INSIGHT_CAPTURE_TOKEN
test -n "$AGENT_INSIGHT_CAPTURE_TOKEN" && echo "个人上报 Key 已设置"
```

压测程序直接读取这两个环境变量。验证普通用户的数据归属时，请使用个人上报 Key。不要填网页 Cookie、账号密码、平台初始化 Token 或设备安装 Key（`aii1_`）。网页退出后，仍可凭有效的个人 Key 上报。修改密码会使原 Key 失效，请重新获取，必要时更新插件配置。

### 3.2 检查 OpenCode 插件位置

| 可选变量 | 默认位置 | 何时设置 |
|---|---|---|
| `OPENCODE_CONFIG_DIR` | `$XDG_CONFIG_HOME/opencode`，未配置 XDG 时为 `~/.config/opencode` | 插件安装到其他目录时，填写包含 `plugins/` 的目录 |
| `XDG_CONFIG_HOME` | `~/.config` | 使用自定义 XDG 配置根目录时生效，显式的 `OPENCODE_CONFIG_DIR` 优先 |
| `AGENT_INSIGHT_HOME` | `~/.agent-insight` | 上传程序在其他目录时，填写包含 `opencode-uploader.cjs` 的目录 |
| `INSIGHT_RUNTIME_ROOT` | 仓库的 `extensions/observation/agent-runtimes` | 测试另一份框架适配源码时设置，通常保留默认值 |

默认位置无需导出这些变量。若你的两份文件安装在 `$HOME/bench/opencode` 和 `$HOME/bench/insight`，可按实际路径覆盖。

```bash
export OPENCODE_CONFIG_DIR="$HOME/bench/opencode"
export AGENT_INSIGHT_HOME="$HOME/bench/insight"
```

检查实际使用的文件。以下命令兼容默认目录和自定义目录。

```bash
node --version
opencode --version
config_dir="${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
insight_dir="${AGENT_INSIGHT_HOME:-$HOME/.agent-insight}"
ls "$config_dir/plugins/opencode-collector.js" "$insight_dir/opencode-uploader.cjs"
```

两份文件都应存在。脚本会把它们复制到每个完整上报任务的临时目录。路径变量只决定所选文件，不会自动把客户端 `.env` 中的服务地址和凭据导入当前终端。

### 3.3 检查变量的生效范围

```bash
printf '平台地址 %s\n' "$AGENT_INSIGHT_PLATFORM_URL"
if test -n "$AGENT_INSIGHT_CAPTURE_TOKEN"; then echo 'Key 已配置'; else echo 'Key 缺失'; fi
```

`export` 在当前终端及其后续子进程中有效。切换目录不会清除变量，新开终端通常要重新激活虚拟环境、重新执行第 3 节。出现 `(venv)` 只能说明环境可能已激活，不能证明 Key 已配置。测试结束后可运行 `unset AGENT_INSIGHT_CAPTURE_TOKEN`。

## 4. 检查框架支持范围

```bash
python3 -B tools/collector_performance/collector_performance.py --list-frameworks
python3 -B tools/collector_performance/collector_performance.py --detect
```

`--list-frameworks` 读取[本地配置表](collector_performance.json)，列出 21 个目标。`--detect` 额外查找当前 PATH 中的可执行文件或当前 Python 环境的包版本。两条命令均不连接服务，也不验证插件、登录或上报。下面是两行检测结果示例。

```text
opencode    built-in         -       traces    /usr/local/bin/opencode
hermes      external driver  replay  traces    not detected
```

从左到右依次为框架标识、宿主启动方式、回放能力、上报信号、探测结果（仅 `--detect`）。`built-in` 表示脚本可直接启动宿主或 SDK。`external driver` 表示完整宿主测试需要自备驱动。`replay` 表示另可单独回放事件，`-` 表示没有这种方式。`not detected` 只表示未找到已知入口，仍可检查 `--binary`、外部驱动或支持的回放方式。

### 21 个目标与前置条件

下表“并发”指 `concurrent`，“复杂”指 `complex`。回放只允许这两种场景，测试的是事件处理开销。外部驱动需自行实现所选场景。内置 OpenCode 支持全部四种场景。

| --framework | 可直接运行的范围 | 条件和边界 |
|---|---|---|
| opencode | 直接，全部场景 | CLI 及已安装的 `~/.config/opencode/plugins/opencode-collector.js` 和 `~/.agent-insight/opencode-uploader.cjs`。支持 OPENCODE_CONFIG_DIR、XDG_CONFIG_HOME、AGENT_INSIGHT_HOME。只复制到临时目录，报告记录文件哈希 |
| openclaw | 直接，并发 | 需要显式传 `--claw-plugin 2026.9.2` 等与本机匹配的版本。每次完整组在临时 HOME 联网安装官方 diagnostics-otel，启动隔离 Gateway，安装和启动耗时不计 |
| claude | 直接，并发 | Claude Code CLI，采集 OTLP 日志 |
| codeagent | 外部驱动或命令 | 配置 CodeAgent 原生遥测和 HTTP JSON 日志。用原生二进制，避免继承全局包装器 |
| hermes | 回放 | 已注册的 pre/post LLM 和会话结束钩子。真实驱动使用临时 HERMES_HOME 的插件 |
| xiaoo | 直接，并发，也可回放 | 需支持采集钩子的 CLI。旧 CLI 即使输出正确，未上报仍判失败。回放走对话、模型和会话结束钩子 |
| jiuwen | 回放 | 使用 Jiuwen 扩展的会话映射和 Python OTLP 导出器。真实驱动加载 EXTENSION_DIRS 中的扩展 |
| llamaindex | 直接，并发、复杂 | llama-index-core 和项目采集器 |
| langchain | 直接，并发、复杂 | langchain-core、langfuse 和 OTLP 导出器。另可用 langgraph 测状态图，归入此项 |
| autogen | 直接，并发、复杂 | autogen-agentchat、autogen-ext，两个 Agent 轮流协作，非并行子 Agent |
| qoder | 回放 | Node.js，CLI 的真实 hook、队列和上传器 |
| trae | 回放 | Node.js 和仓库已安装的 tsx，向真实上传引擎提供内存事件批次，未启动 IDE |
| actrail | 外部驱动 | 生成 BENCH_ACTRAIL_EXPORTER 指向的 TOML。驱动需控制隔离的 actraild 及 otel-http 插件 |
| pi-agent | 直接，并发、复杂 | pi CLI 与仓库扩展 |
| qwencode | 直接，并发、复杂 | qwen CLI，原生 traces、logs |
| codex | 直接，并发 | Codex CLI 和 Node.js，临时安装仓库 relay |
| deepseek-harness | 回放 | Node.js，真实日志导出、队列和合成上下文。外部驱动可传 --dsh-live |
| qwenpaw | 回放 | 用临时工作目录安装插件并调用采集 SDK |
| mcts-xgovernor | 直接，并发 | 需要 Node.js。设置 `BENCH_MCTS_REPO` 为包含 `testcases_union/res/xgovernor_client.py` 的仓库根目录。使用真实客户端和仓库代理、受控 SSE 上游，不运行搜索树 |
| workbuddy | 回放 | Node.js，Windows 采集器的映射、持久化队列和上传器，不启动桌面程序 |
| dify | 外部驱动 | 配置 Workflow OTLP 和 Agent 轨迹。需由驱动在可访问回环接收端的隔离环境启动对应服务和工作流 |

对于仅支持并发的框架先用 `--profile quick`。只有需要测试的目标才需要安装其依赖。Python SDK 和 Jiuwen 回放还需相应的 OpenTelemetry SDK 与 HTTP OTLP 导出器。`langgraph` 可通过 `--framework langgraph` 单独选择，沿用 LangChain 上报通道。脚本也识别 `pi`、`claude-code`、`qwen-code`、`jiuwenswarm` 和 `openjiuwen` 别名。

## 5. 执行压测

### 5.1 快速验证

在仓库根目录执行。以下示例都在本机启动任务，使用第 3 节设置的平台和个人 Key。

```bash
python3 -B tools/collector_performance/collector_performance.py --framework opencode --profile quick --interval 50 --quiet 1 \
  --output "$HOME/agent-insight-reports/quick-$(date +%Y%m%d-%H%M%S)"
```

示例给异步上传留出 1 秒静默期，便于观察进程退出后到达的请求。首行 `Output:` 给出报告绝对路径。接下来应出现两行成功日志。

```text
opencode 2 1 baseline ok
opencode 2 1 full ok
```

按第 7 节打开报告，确认两组均成功、未加载组没有上报、完整组的请求和确认数相等且大于零，再到平台检查账号归属。如果出现错误列表，先按第 9 节排查。

### 5.2 按需求选择预设

下面列出预设的默认负载。省略 `--output` 时会在当前目录创建报告目录，不必进入结果目录再执行下一条命令。

| 预设（`--profile`） | 场景 | 依次运行的并发档位 | 每档正式轮数 | 预热轮数 | 每个执行者读取数 | 每主任务子 Agent 数 |
|---|---|---|---:|---:|---:|---:|
| `quick`（默认） | `concurrent` | 2 | 1 | 0 | 0 | 0 |
| `standard` | `complex` | 1、2、4 | 10 | 1 | 20 | 0 |
| `stress` | `mixed` | 2、4 | 5 | 1 | 10 | 4 |

标准测试用来观察多轮文件读取下的性能。

```bash
python3 -B tools/collector_performance/collector_performance.py --framework opencode --profile standard
```

压力测试同时使用主任务并发、子 Agent 和文件读取。先按默认压力运行，有余量再增加并发或轮数。

```bash
python3 -B tools/collector_performance/collector_performance.py --framework opencode --profile stress
```

**只增加轮数**可增加样本量，**提高并发数**会增加同时运行的任务数。正式对照建议使用第 10 节示例。

### 5.3 分别测试复杂任务、子 Agent 和混合负载

以下命令各自独立，按需选一条。只传 `--scenario` 时仍继承默认 `quick` 的并发档位和轮数，建议显式指定。

```bash
# 复杂任务，主任务自己调用文件读取工具
python3 -B tools/collector_performance/collector_performance.py --framework opencode \
  --scenario complex --concurrency 2 --reads 10 --iterations 3

# 子 Agent 委派，1 个主任务调用 2 个子 Agent，每个子 Agent 读 2 个文件
python3 -B tools/collector_performance/collector_performance.py --framework opencode \
  --scenario subagent --concurrency 1 --subagents 2 --reads 2 --iterations 3

# 混合负载，增加主任务并发和每个子 Agent 的读取量
python3 -B tools/collector_performance/collector_performance.py --framework opencode \
  --scenario mixed --concurrency 2,4 --subagents 4 --reads 10 --iterations 3
```

OpenCode 的 `subagent` 和 `mixed` 都执行真实委派，通过参数改变任务规模。脚本核验文件标记、子任务结果、最终回答以及完整组的子会话标识。实际重叠程度看 `samples.json` 中的 `overlappingChildCalls`。

### 5.4 多框架串行运行

确认本地具备相应的 CLI 和插件后，可依次测试多个框架。示例中任一框架失败即停止循环。先从列表中移除未安装的目标。

```bash
for framework in opencode pi-agent
do
  python3 -B tools/collector_performance/collector_performance.py --framework "$framework" --profile quick || break
done
```

同一份脚本文件有互斥锁，只能同时运行一个压测进程。不同工作区和容器可能不共享锁，建议一次只测一个框架，避免互相争抢资源。

## 6. 命令行参数详解

运行 `python3 -B tools/collector_performance/collector_performance.py --help` 或 `-h` 可查看帮助。以下 24 个选项都以 `--` 开头。开关直接添加，默认不启用。带值的选项在后面空一格填写值。除表中注明的特定模式外，均可省略。

### 6.1 框架、模式和输出

| 参数 | 类型与默认值 | 含义及示例 |
|---|---|---|
| `--framework` | 名称，`opencode` | 单次只选一个框架，如 `--framework pi-agent`，使用第 4 节的标识 |
| `--binary` | 路径或命令名，默认从 PATH 查找 | 替换内置 CLI 启动程序，如 `--binary /usr/local/bin/opencode`。不会修改 `--detect` 的探测结果 |
| `--list-frameworks` | 开关 | 打印注册表后退出，不运行任务 |
| `--detect` | 开关 | 打印注册表和本地探测结果后退出。要在实际测试用的虚拟环境中执行 |
| `--profile` | 枚举，`quick` | `quick`、`standard`、`stress`，详见第 5 节预设表 |
| `--scenario` | 枚举，取自预设 | `concurrent`、`complex`、`subagent`、`mixed`，决定工作量的合法组合 |
| `--output` | 目录，默认 `./collector-<框架>-YYYYMMDD-HHMMSS` | 如 `--output "$HOME/bench/run-01"`。父目录可自动创建，目标目录必须尚不存在，防止覆盖 |
| `--debug` | 开关 | 输出受控模型可用工具、委派参数和部分 CLI 错误提示到标准错误。分享前检查日志是否含敏感信息 |

### 6.2 压力负载与资源采样

| 参数 | 类型、范围和默认值 | 含义及示例 |
|---|---|---|
| `--concurrency` | 1～8 的整数或列表，取自预设 | `--concurrency 2,4` 先跑 2 并发再跑 4 并发。英文逗号分隔，不加空格，重复档位会去重 |
| `--iterations` | 整数 1～300，取自预设 | `--iterations 10` 每档执行 10 轮，每轮两组各执行一次 |
| `--warmup` | 整数 0～10，取自预设 | `--warmup 1` 每档先做 1 轮两组预热。预热不进入正式汇总，但会产生完整组数据 |
| `--reads` | 整数 0～50，按预设及场景选取 | `--reads 10` 在 OpenCode 委派场景表示每个子任务读 10 个文件。SDK 或回放对应调用或事件工作量 |
| `--subagents` | 整数 0～8，按预设及场景选取 | `--subagents 4` 每个主任务委派 4 个子 Agent，实际并行度由框架调度 |
| `--interval` | 整数 20～1000 ms，默认 200 ms | `--interval 50` 约每 50 ms 采样一次。短任务推荐 20～50 ms，间隔越短采样开销越大 |

### 6.3 超时与静默期

| 参数 | 类型、范围和默认值 | 用途 |
|---|---|---|
| `--timeout` | 整数 1～1800 秒，默认 120 秒 | 如 `--timeout 180`，限制单个任务进程的运行时间 |
| `--ack-timeout` | 整数 1～60 秒，默认 10 秒 | 如 `--ack-timeout 20`，进程退出后给中转等待最后上报确认的时间。不会改变单次 HTTP 请求的 8 秒超时 |
| `--quiet` | 可含小数，默认 0.3 秒 | 如 `--quiet 0.5`，给迟到的请求留出静默期。满足 `0 ≤ quiet < ack-timeout` |

### 6.4 模型、回放与高级适配

| 参数 | 类型与默认值 | 用途及限制 |
|---|---|---|
| `--model` | 枚举，`controlled` | 默认受控响应。`--model real` 只用于 OpenCode、Pi 内置 `concurrent`，需设置第 11 节的模型变量 |
| `--replay` | 开关 | 如 `--framework qoder --replay`。仅限支持回放的目标及 `concurrent`、`complex`，不能与真实模型、驱动或外部命令同用 |
| `--driver` | 可执行文件路径，默认未指定 | 如 `--driver /opt/bench/run-agent`，接入可信的外部驱动。仅支持外部驱动的框架做完整宿主测试时需要提供驱动或适用的命令 |
| `--command-json` | JSON 字符串数组，默认未指定 | 如 `--command-json '["/opt/bench/runner","{prompt}"]'`。只支持 `concurrent`，与 `--driver` 互斥。占位符须为独立参数 |
| `--pass-env` | 变量名，可重复，默认不额外传入 | 如 `--pass-env MY_AGENT_CONFIG`，仅适用于外部驱动或命令。变量必须已导出，不能覆盖脚本保留的变量 |
| `--claw-plugin` | `主版本.次版本.补丁号`，默认未指定 | OpenClaw 内置测试必填，如 `--claw-plugin 2026.9.2`，按本机版本选择。完整组会在隔离目录联网安装 |
| `--dsh-live` | 开关 | DeepSeek Harness 外部驱动的完整组配置中启用 `live`。该选项不会自行启动宿主 |

### 6.5 如何组合参数

首先选择预设，再用命令行覆盖对应项。`--scenario` 覆盖场景后，并发档位、正式轮数和预热轮数继续沿用所选预设。未显式指定的文件读取数和子 Agent 数按下表调整。

| 场景 | `--reads` | `--subagents` |
|---|---|---|
| `concurrent` | 必须为 0 | 必须为 0 |
| `complex` | 1～50，取预设非零值，否则 20 | 必须为 0 |
| `subagent`、`mixed` | 1～50，取预设非零值，否则 2 | 1～8，取预设非零值，否则 2 |

每档要求 **主任务并发数 ×（1 + 每主任务的子 Agent 数）≤ 40**。例如 8 并发配 4 个子 Agent 合计 40，允许执行。配 8 个子 Agent 合计 72，参数检查会拒绝。该上限不代表机器一定能承载 40 个任务，建议从 2 并发开始逐档增加。

## 7. 检查日志、报告和平台数据

### 7.1 读懂终端输出

```text
opencode 2 warmup full ok
opencode 2 warmup baseline ok
opencode 2 1 baseline ok
opencode 2 1 full ok
```

每行从左到右是框架、并发档位、轮次、组别和状态。`warmup` 表示预热，数字从 1 开始表示正式轮次。`ok` 表示该组当轮全部任务通过。`['upload']` 等列表列出失败任务的错误码。**预热也要看日志**，其失败不会单独把正式结果标为失败。

在脚本退出后立即运行 `echo $?` 查看退出码，执行其他命令后该值会被覆盖。

| 退出码 | 含义与处理 |
|---|---|
| `0` | 正式轮全部通过，或帮助、列举、检测命令正常结束 |
| `1` | 启动或运行异常，先检查依赖、目录和环境变量 |
| `2` | 参数不合法或正式轮有失败样本。前者通常打印用法，后者查看 `failed` 报告 |
| `130` | 操作中断，检查已保存的完整轮次 |

### 7.2 打开报告

默认输出在执行时的工作目录。指定 `--output` 时以终端首行 `Output:` 后的绝对路径为准。每完成一整轮对照后更新结果，按 Ctrl+C 中断时已完成的整轮仍可查看。目录示例。

```text
collector-opencode-YYYYMMDD-HHMMSS/
├── report.md
├── summary.csv
└── samples.json
```

将首行报告目录复制到下面的输入提示中，不含 `Output:`。只读取文件，不切换工作目录。

```bash
printf '粘贴报告目录并按回车 '
IFS= read -r report_dir
cat "$report_dir/report.md"
```

- **`report.md`** 先看 `completed`、`failed`、`running` 或 `interrupted`，再看每档的配对数和有效资源轮次，最后比较指标。即使有报告文件也可能有失败。
- **`summary.csv`** 每档 4 行，每个指标一行，用于表格对比。`changePct` 中的 `15` 表示 `15%`。导入表格后不要再将该值直接套用乘百的百分数格式。
- **`samples.json`** 查看 `meta` 中的预设、实际参数、系统和版本，OpenCode 还记录插件及上传器哈希。`waves` 记录每档每轮、每组每个任务的证据，`summary` 存放汇总值。预热数据不写入正式样本。

读取失败任务的诊断字段。使用上面设置的 `report_dir`，输出为空表示已记录的样本中未发现失败，还要核对报告状态与轮数。

```bash
python3 - "$report_dir/samples.json" <<'PY'
import json, sys
from pathlib import Path

data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
fields = ("error", "http", "uploadRequests", "acknowledged", "received",
          "children", "childSpans", "relayErrors")
for wave in data["waves"]:
    for arm in ("baseline", "full"):
        for index, sample in enumerate(wave[arm]["samples"], 1):
            if not sample["success"]:
                print(wave["width"], wave["round"], arm, index,
                      {k: sample.get(k) for k in fields})
PY
```

### 7.3 到平台验证上报

1. 用获取个人 Key 的同一普通账号进入「运行观测 → 链路追踪」，选择本次时间范围、框架和当前用户。OpenCode 示例可搜索 `Inspect the fixture` 或 `PERF_OK_`。
2. 先检查主任务，再切换范围检查子 Agent。打开一条轨迹，核对任务输入、输出、工具调用及子任务关联。看不到时，先等后台索引完成再刷新。
3. 以新增任务为准。一个任务可能多次分批上报，HTTP 请求数、主任务数、子任务数是不同的计数。完整组确认成功只表示脚本观察到的请求已通过响应校验，不能据此断定后台已完成持久化或没有重复 span。

## 8. 解读性能指标

| 指标 | 口径 |
|---|---|
| 平均执行时延 | 对有效配对任务分别计算两组平均耗时。从创建任务进程到进程退出，含框架启动及同步刷新 |
| 平均 CPU 使用率 | 每轮所跟踪进程的用户态和内核态 CPU 秒数之和除以采样窗口秒数和逻辑核数，取各有效轮平均。窗口包含退出后的上报等待和静默期 |
| 峰值内存使用率 | 各采样点进程树 RSS 总和的峰值除以物理内存，同时给出 MiB。共享页可能重复计算 |
| 磁盘新增占用率 | 本轮临时目录相对准备完毕时的逻辑文件大小增长峰值除以所在卷总容量，排除 node_modules、.npm 和符号链接。磁盘忙碌时间和写带宽不在此指标内 |

**有效样本决定哪些数值可以比较。** 同一并发档位按轮次和任务位置配对。两组对应任务都成功才计入时延，整轮所有配对都成功才计入资源汇总。没有有效资源轮次时，资源指标显示 `—`。组别说明仍列出观测到的 RSS 和磁盘峰值，可能包含失败轮次。短命进程可能在两次采样之间退出。

报告按数值标注单位。变化量等于完整上报值减去未加载值，相对变化率等于变化量除以未加载值再乘以 100%。以下是计算示例，实际以本机报告为准。

| 指标 | 未加载 | 完整上报 | 变化量 | 相对变化率 |
|---|---:|---:|---:|---:|
| 平均执行时延 | 1000 ms | 1200 ms | 200 ms | 20% |
| 平均 CPU | 10% | 12% | 2 个百分点 | 20% |
| 峰值内存 | 5% | 6% | 1 个百分点 | 20% |
| 磁盘新增占用 | 0.004% | 0.005% | 0.001 个百分点 | 25% |

- 样本不足或分母为零时，无法计算的值在 Markdown 中显示 `—`，CSV 留空，JSON 写入 `null`。
- `tailMs` 记录框架退出后到最后一次上报确认的额外等待，不计入进程执行时延。平台轨迹时长与脚本统计窗口不同，不能直接互换。
- 先核对错误记录、上报确认数和配对数量，再看平均执行时延和各项资源的绝对增量。磁盘基数很小时相对变化容易放大，可同时比较 MiB。重复多批后再判断是否超出自己的性能预算。
- 调整 `--quiet` 会改变资源采样窗口。对比两次运行时保持相同设置。对已结束进程，较长的静默期可能降低整轮平均 CPU。

## 9. 常见问题与排查顺序

| 现象或错误 | 如何处理 |
|---|---|
| `can't open file` 或 `No such file or directory` | 若终端当前目录是 `collector-opencode-...`，先执行 `cd "$(git rev-parse --show-toplevel)"`。若结果在仓库外，先返回克隆仓库的实际路径。用 `ls tools/collector_performance/collector_performance.py` 验证 |
| `No module named psutil` 或 `opentelemetry` | 执行 `python3 -c 'import sys; print(sys.executable)'`，在该解释器对应环境中按第 2 节安装依赖。`--detect` 成功不代表依赖齐全 |
| `framework CLI missing` 或 `SDK missing` | 检查 `command -v opencode`、`--detect`、虚拟环境和 PATH。需要时指定 `--binary` |
| `OpenCode collector or uploader missing` | 按第 3.2 节检查两个文件，确认自定义变量指向目录且没有沿用旧版本的路径 |
| `KeyError`、`empty token` 或 `platform URL must be origin` | 重新导出必填变量。去除多余路径和空白，远程地址使用 HTTPS。脚本不会通过登录页面自动获取个人 Key |
| HTTP 401 / 403 | 核对账号、平台、个人上报 Key 是否匹配。改密后重新获取。403 还应检查权限和请求来源策略 |
| `incompatible workload`、`invalid limits` 或 `scenario requires --driver` | 按第 4、6 节核对框架、场景、读取数、子任务数、并发上限和等待时间。先尝试当前框架支持的最小场景 |
| `FileExistsError` 或 `another framework is already running` | 使用新的 `--output` 目录，等当前压测结束后再执行下一条命令 |
| `baseline_emitted` | 未加载组发出了采集请求。检查外部驱动是否复用了已装插件的服务或用户会话 |
| `output` | 脚本没有在 CLI 返回的可见文本中匹配到期望的任务标记。即使请求全部确认，任务仍会失败。保留原报告，核对该轮平台轨迹的最终输出，按相同参数复测，再降到单并发排查 |
| `workload`、`children` | 文件读取或子任务完成证据不足。核对 CLI 版本及工具支持，单并发加 `--debug` 复现。对比两组是否都失败 |
| `child_trace_missing` | 子 Agent 已执行，但完整组缺少足够的子会话标识。检查采集器版本、平台轨迹及子任务关联 |
| `upload` | 按第 7.2 节查看失败任务。0 次请求时检查插件是否加载。有请求时比较请求数、确认数、主信号、`http` 和 `relayErrors`。`http` 只保留最后一次状态，即使为 200 也可能有未确认请求。保留原报告，尝试 `--quiet 1 --ack-timeout 20` 复测并核对平台索引 |
| `driver_evidence` | 检查驱动是否逐行刷新 JSON、返回期望 ID、足够的读取证据及互不重复的子会话 ID |
| `timeout` 或 `exit_数字` | 缩小并发、读取量和子任务数，检查框架是否能独立启动。任务确实较慢时增大 `--timeout`，上报等待由 `--ack-timeout` 控制 |
| 时延或资源显示 `—` | 时延至少需要一对有效样本，资源至少需要一整轮全部任务通过。先检查失败任务的错误码 |
| 上报已确认，平台没有数据 | 核对 Web 地址、账号、时间范围、框架及主子任务筛选，检查后台批次索引状态和服务日志 |

## 10. 完整复测示例

已按第 2～3 节配置当前终端后，从仓库任一子目录执行。此次复测显式将 `stress` 的正式轮数从 5 改为 10，采样间隔从 200 ms 改为 50 ms。报告保存在仓库外，可直接用变量定位。

```bash
cd "$(git rev-parse --show-toplevel)"
report_dir="$HOME/agent-insight-reports/opencode-$(date +%Y%m%d-%H%M%S)"
python3 -B tools/collector_performance/collector_performance.py \
  --framework opencode --profile stress --scenario mixed \
  --concurrency 2,4 --iterations 10 --warmup 1 \
  --reads 10 --subagents 4 --interval 50 \
  --timeout 120 --ack-timeout 10 --quiet 0.3 \
  --output "$report_dir"
result=$?
printf '退出码 %s\n报告目录 %s\n' "$result" "$report_dir"
if test -f "$report_dir/report.md"; then cat "$report_dir/report.md"; fi
```

| 每组计划负载 | 2 并发 | 4 并发 |
|---|---:|---:|
| 每轮主任务 / 子任务数 | 2 / 8 | 4 / 16 |
| 每轮计划文件读取次数 | 80 | 160 |
| 10 轮正式主任务数 | 20 | 40 |
| 10 轮正式子任务数 | 80 | 160 |
| 另 1 轮预热的主任务数 | 2 | 4 |

每组共 60 个正式主任务、240 个正式子任务、2400 次计划读取。未加载组应无上报。完整组含预热预计产生 66 个主任务、264 个子任务。用本次测试前后的新增记录核对，避免把上一次快速检查也算进去。

## 11. 高级用法

### 11.1 真实模型

仅支持 OpenCode、Pi 的内置 `concurrent`。准备兼容 Chat Completions 的服务。真实请求可能产生费用，会将测试内容传给指定模型服务。模型密钥与平台个人上报 Key 分开管理。

| 变量 | 必填条件 | 含义 |
|---|---|---|
| `BENCH_MODEL_BASE_URL` | `--model real` | 模型服务地址，保留版本路径，如 `https://model.example.com/v1`。脚本会拼接 `/chat/completions` |
| `BENCH_MODEL_ID` | `--model real` | 模型服务实际提供的模型名 |
| `BENCH_MODEL_KEY` | `--model real` | 模型服务的 API Key，建议用第 3 节的隐藏输入方式设置 |

配置好三个变量，再用小规模请求验证。

```bash
python3 -B tools/collector_performance/collector_performance.py --framework opencode \
  --model real --scenario concurrent --concurrency 1 --iterations 1
```

真实模型测试关闭工具调用，先缓冲模型响应再交给框架。平均执行时延包含模型请求和响应缓冲的耗时。

### 11.2 事件回放

用于暂时无法运行完整宿主的场景。以下示例回放 Qoder 的采集事件，无需启动 IDE，仍需 Node.js、仓库中的采集器、有效的平台地址及上报 Key。

```bash
python3 -B tools/collector_performance/collector_performance.py --framework qoder --replay \
  --scenario complex --concurrency 2 --reads 5 --iterations 2 --interval 20
```

报告中的 `collector-replay` 表示合成事件回放。比较结果只用于评估该采集器处理事件的开销。未传 `--replay` 时，程序不会把不支持的宿主场景自动改为回放。

### 11.3 外部驱动

使用 `--driver /absolute/path/to/executable` 启动可信的本机可执行文件。脚本仅传入隔离的基础环境、BENCH 任务变量及完整组采集配置。用 `--pass-env NAME` 逐项传入额外的框架配置。驱动必须启动相应框架、切换采集器、执行相同任务并等到队列刷新完成。禁止复用已安装采集器的用户会话作为未加载组。脚本不替换运行中的桌面程序、Dify 或系统守护进程。仅统计本地子进程资源，外部服务或其他容器资源不在采样范围内。

驱动读取 `BENCH_FRAMEWORK`、`BENCH_VARIANT`（baseline/full）、`BENCH_SCENARIO`、`BENCH_ID`、`BENCH_PROMPT`、`BENCH_CHILDREN`、`BENCH_READS`、`BENCH_WORKSPACE` 和 `BENCH_RUNTIME`（仓库运行时路径提示，Dify 无对应源码目录）。完整组的上报地址和一次性凭据指向本机中转。子进程只接触本轮临时 Key。容器内的 127.0.0.1 指向容器自身，驱动与框架须能访问相同回环地址。

驱动须向标准输出写入至少一条非空的 `text` 事件，任务完成后再写入一条 `complete` 事件作为执行证据。每条事件为一行 JSON。示例中的 id 替换为 BENCH_ID 的值，reads 和 children 必须取自实际完成的读取与子会话。

```jsonl
{"event":"text","text":"正在核对依赖"}
{"event":"complete","id":"PERF_OK_example","reads":10,"children":["child-a","child-b"]}
```

简单 CLI 也可用 `--command-json '["/path/to/cli","{prompt}"]'`。仅适用于 concurrent，替换独立参数后直接运行，不经过 shell。要求 CLI 单独一行输出提示中的完成标记。外部模式依赖驱动如实报告工作量，不具备 OpenCode 内置的子会话交叉校验。

不要通过 `--pass-env` 传递个人上报 Key。已存在的隔离环境变量以及 `AGENT_INSIGHT_`、`OTEL_`、`BENCH_`、`OTLP_` 前缀的变量由脚本管理。传递变量时只写已导出的变量名，不写值。

### 11.4 本地自检

在仓库根目录执行下列命令，验证帮助、驱动环境、本机中转和报告格式。单元测试模拟上报响应，真实接入仍需第 5 节的快速验证。

```bash
python3 -B test/UT/extensions/observation/test_collector_performance.py -v
```
