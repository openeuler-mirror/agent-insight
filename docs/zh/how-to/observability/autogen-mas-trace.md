# AutoGen MAS 接入 Agent Insight Trace

本指南对应独立的 `agent-insight-autogen 0.1.0`。MAS 无需平台源码，安装一个 Trace SDK 即可；使用 MAS 自己的模型和工具，保留原有编排。

## 1. 安装 SDK

打开平台的「接入配置 → 安装」页面，在 AutoGen Trace 卡片复制安装命令；展开「配置与代码接入」可复制当前平台地址、Key 和接入片段。安装包未部署时，卡片会提示联系维护者。

在运行 MAS 的 Python 环境安装平台维护者提供的 wheel：

```bash
python -m pip install "https://你的平台地址/autogen/packages/0.1.0/agent_insight_autogen-0.1.0-py3-none-any.whl"
```

SDK 尚未发布到 PyPI。标准构建和发布会生成安装产物；下载 404 时请维护者检查部署是否包含对应静态文件，不能用不带下载地址的包名代替。

开发者本地也可从仓库安装：

```bash
python -m pip install ./scripts/autogen_trace
```

已有环境更新同版本开发包时，在安装命令中加 `--force-reinstall --no-deps --no-cache-dir`；缺少依赖的新环境使用普通安装。随后执行 `python -m pip check`。

## 2. 配置 MAS 自己的 .env

在启动 MAS 的工作目录添加：

```dotenv
AGENT_INSIGHT_URL=https://你的平台地址
AGENT_INSIGHT_API_KEY=平台生成的APIKey
```

保留原有模型配置。SDK 读取这两项 Trace 配置，不会把整个 `.env` 注入环境；进程环境变量优先。

## 3. 修改接入位置

在创建普通 AssistantAgent 的文件中，将 `from autogen_agentchat.agents import AssistantAgent` 替换为下列导入，原创建语句保持不变：

```python
from agent_insight_autogen import AssistantAgent

agent = AssistantAgent("worker", model_client=model, tools=tools)
```

在原有 async 函数中，将 `result = await team.run(task=task)` 替换为下列代码，沿用原来的运行参数。初始化、刷新和关闭由上下文统一管理：

```python
from agent_insight_autogen import AutoGenTrace

async with AutoGenTrace.from_env() as insight:
    result = await insight.run(team, task=task)
```

不必另写采集器的 `try/finally` 或 `close()`。长驻服务在应用生命周期中进入一次上下文，复用同一个采集器，等待所有任务完成后再退出；不要为每个请求反复初始化或关闭共享采集器。模型客户端仍由 MAS 自己管理和关闭。

原有 `create_assistant_agent`、`insight.agent()` 和显式 `close()/aclose()` 入口继续可用。

导入别名是函数工厂，不是类。涉及继承、`isinstance`、`load_component` 或自定义 Agent 的代码，保留官方类，通过 `insight.agent(OfficialAgent, ...)` 创建观测对象。每个创建 Agent 的相关文件修改一次导入。

任务名默认使用工作目录名，也可给 `run()` 传入 `name`。非标准编排提供 `run(task=..., **kwargs)` 薄入口即可，不要求改成 GroupChat。

流式入口使用 `insight.run_stream()`；可能提前结束时，在同一个 asyncio Task 中使用 `contextlib.aclosing` 清理流。取消令牌单向传入每次任务，不会因提前关闭一个流而取消调用方共享的令牌。

```python
from contextlib import aclosing
from agent_insight_autogen import AutoGenTrace

async with AutoGenTrace.from_env() as insight:
    async with aclosing(insight.run_stream(team, task=task)) as stream:
        async for message in stream:
            print(message)
```

`print(message)` 可替换为原有消息处理。非流式和流式入口二选一。

其他官方 Agent（例如 CodeExecutorAgent）保留官方类，通过通用入口创建：

```python
from autogen_agentchat.agents import CodeExecutorAgent

def get_executor_agent(executor, insight):
    return insight.agent(
        CodeExecutorAgent, name="executor", code_executor=executor
    )
```

在采集器上下文内创建这类 Agent 和 Team；如果创建函数分散在多个文件，将同一个 `insight` 逐层传入，例如 `get_executor_agent(executor, insight)`。任务入口文件需导入 `AutoGenTrace`。MAS 在其他机器上运行时，安装命令和 `.env` 中的平台地址均应使用该机器可访问的地址，不能使用 `localhost`。


## 4. 免费最小示例

安装与当前 `autogen-agentchat` 相同版本的 `autogen-ext`，保存下列代码，在配置好 `.env` 的目录执行。Replay 不调用付费模型。

```python
import asyncio
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_ext.models.replay import ReplayChatCompletionClient
from agent_insight_autogen import AutoGenTrace, AssistantAgent

async def main():
    model = ReplayChatCompletionClient(["Research complete", "Reviewed"])
    try:
        async with AutoGenTrace.from_env() as insight:
            agents = [AssistantAgent("researcher", model_client=model),
                      AssistantAgent("reviewer", model_client=model)]
            team = RoundRobinGroupChat(agents, termination_condition=MaxMessageTermination(3))
            result = await insight.run(team, task="Review the research")
            print(result.messages[-1].content)
    finally:
        await model.close()

asyncio.run(main())
```

示例中的 `finally` 用于关闭 MAS 自己的模型客户端，Trace 采集器已经由 `async with` 自动清理。预期输出 `Reviewed`。任务完成后登录生成该 Key 的账号，在 Trace 页面刷新，核对项目名称、两个 Agent、模型输入输出和 Token。工具参数结果由官方工具事件提供，实际工具项目还需核对调用次数与结果。

## 5. 采集机制与范围

复用 AutoGen 原生 OTel Span 和官方工具事件，通过必要的公开接口包装补充任务／Agent 边界、模型输入输出、Token 和执行关联。已有原生 Agent Span 时优先复用，不修改 AutoGen 源码，不全局替换框架方法。

Trace 通过现有 OTLP 接口 `/api/ingest/otel/v1/traces` 批量上报，以 `x-witty-api-key` 认证。平台按 Span 分流、聚合并使用已有存储和展示能力。完整轨迹在任务结束后查看。AutoGen 适配层为调用统计单独转换模型角色并排除合成调用；保存的 Trace 原文和 Agent 归属保持不变。

- SDK 依赖范围为 `autogen-agentchat>=0.4.9,<0.8`；代表版本是 0.4.9、0.5.7、0.6.2、0.7.5，不承诺其他版本已经逐一认证。
- Python 运行要求 >=3.10，构建脚本要求 Python >=3.11。
- 执行失败依据 OTel 标准 ERROR 状态；任务取消或提前关闭流时，受中断的任务、Agent 和模型 Span 使用 ERROR 状态及 `error.type=CancelledError`，平台映射为已有的“已中断”（`executionStatus=interrupted`），普通异常映射为“失败”。`agent.insight.trace.completed` 仅表示轨迹已结束，不表示执行成功。取消和业务异常继续向上传递，资源清理保持执行。
- 输入输出可能含敏感内容。观测故障记录警告并尽量保留业务执行，可能导致观测数据缺失；不保证进程被强制终止后尾部数据仍能送达。
- 自定义 Agent 绕过 `on_messages_stream` 或 `model_client` 时，需要核对覆盖情况。
- Skill 识别复用平台已有规则：MAS 通过 `load_skill(name=...)` 或 `skill(name=...)` 明确加载技能时，官方工具请求/结果会显示为 Skill 节点，保留参数、返回内容、可获得的官方工具耗时及所属 Agent。普通工具和仅写入提示词的技能不自动识别。
- SDK 不提供技能加载器或执行系统。上述名称应保留给实际加载技能的工具；工具返回失败时仍保留该次调用及失败状态，不表示加载成功。Skill 没有独立模型 Token，Token 归实际 LLM 调用；Skill 加载作为工具执行参与调用统计，不另造一次调用。

## 6. 平台维护者构建

SDK 发布构建机需提供 Python >=3.11、venv 和可访问的 Python 包索引；Debian/Ubuntu 可安装 `python3-venv`。SDK 运行环境仍只要求 Python >=3.10。构建使用临时虚拟环境，不往平台的 Python 环境安装依赖。

- 普通源码开发执行 `npm ci`、`npm run dev`，Web 构建执行 `npm run build`。前置脚本只检查并复用已有安装包，不调用 Python、不联网构建 SDK。缺少安装包时警告并继续，安装卡片显示未部署提示；不使用 AutoGen 的开发者无需安装 Python。
- 需要启用 AutoGen 下载时，维护者执行 `node scripts/build-autogen-packages.cjs`，生成并校验 wheel、版本、清单及 SHA-256。该命令失败会返回非零退出码。
- `npm pack` / `npm publish` 的 prepack 流程仍强制重新生成并校验产物，刷新 `.next/standalone/public/autogen/packages`；构建失败则停止发布。先执行 `npm run build` 再打包。
- npm 版镜像使用发布包自带的静态产物，Dockerfile 在安装后通过 `--check` 校验清单和 wheel。源码模式复用已有产物；需要完整 AutoGen 功能的源码镜像应在打包前执行上述严格构建命令。SDK 不在服务请求中构建。
- 源码部署使用 `npm start` 时，已有入口会将 public 同步到 standalone。手动部署 standalone 时，同步 `.next/static` 和 public。

仅需单独构建 SDK 时，可执行：

```bash
python3 scripts/autogen_trace/build_wheels.py
```

wheel 和 manifest 是发布产物，不提交到 Git；SDK 不含模型凭据。安装卡片读取清单并生成下载命令。部署后应确认 `/autogen/packages/manifest.json` 和清单对应的版本目录下 wheel 均返回 200，再在全新 Python 虚拟环境运行卡片命令及 `python -m pip check`。
