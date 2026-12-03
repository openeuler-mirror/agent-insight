# agent-insight-qwenpaw

QwenPaw AgentInsight Trace 采集器：把 Agent 调用链、子 Agent、Skill、Tool、
LLM、MCP、Channel、Cron 八类 Trace 通过 OTLP 上报到 AgentInsight 看板。

## 推荐安装

在 Agent Insight 看板的 **安装指导** 页面选择 **QwenPaw**，复制生成的
一行安装命令到 QwenPaw 所在的 Linux 或 macOS 机器执行。安装脚本使用 Python 3.11+
解包内置采集器，将插件写入 QwenPaw 的插件目录。可用 `AGENT_INSIGHT_QWENPAW_PYTHON`
指定目标 Python，或用 `QWENPAW_WORKING_DIR` 指定 QwenPaw 工作目录。完成后重启 QwenPaw。

安装后会把 `plugin.json + backend.py + qwenpaw_insight/` 复制到 QwenPaw 的 plugins 目录，
以仅当前用户可读写的权限更新 `config.json` 中的上报地址和凭据。重复安装会保留其他插件
设置和已有 spool。默认 spool 目录（AC3）：

```
~/.agent-insight/otel_data/qwenpaw/
```

多账号场景下，不同 API Key 的数据写入隔离子目录（AC4）：

```
~/.agent-insight/otel_data/qwenpaw/<api-key-hash-8>/
```

## 手动安装 / 开发调试

下载并解压采集器 ZIP，在解压目录执行以下命令。先将个人上报 Key 设置到
`AGENT_INSIGHT_CAPTURE_TOKEN`：

```bash
python3 -m qwenpaw_insight.cli install --host https://insight.example
```

## 可选 in-process 调试入口

常规接入不需要修改业务入口；下面的方式只用于源码调试或无法使用 QwenPaw plugins
目录的场景。

```python
import qwenpaw_insight
qwenpaw_insight.setup()
```

设置上报地址和凭据后调用该调试入口。

## 卸载（AC27-AC30）

```bash
python3 -m qwenpaw_insight.cli uninstall --keep-spool
```

`uninstall` 清理本插件的目录和配置。使用 `--keep-spool` 保留已有数据队列。

## 配置优先级

读取成对的上报地址和凭据，优先级为环境变量、插件配置和
`~/.agent-insight/.env`。采集器发送 Bearer Authorization。远程地址使用 HTTPS，
本机回环地址可以使用 HTTP。

- `AGENT_INSIGHT_OTLP_TRACES_URL`：项目级 OTLP Trace 完整地址。旧环境变量
  `AGENT_INSIGHT_OTLP_ENDPOINT` 可作为地址来源。
- `AGENT_INSIGHT_CAPTURE_TOKEN`：个人上报 Key。`AGENT_INSIGHT_API_KEY` 可作兼容来源。
- `AGENT_INSIGHT_PLATFORM_URL`：未填写完整地址时，从平台地址生成默认项目的上报地址。
- `OTEL_SERVICE_NAME`：默认 `qwenpaw`（服务端 QwenPaw Adapter 靠它匹配）

## 模块说明

- `otlp.py`：OTLP JSON span 构建与内容截断（默认 2000 字符，AC16）
- `sanitize.py`：敏感信息脱敏（API Key / token / 密码，AC12）
- `exporter.py`：spool 文件 + 后台线程异步上传 + 定时扫描（AC20）
  + 指数退避重试（AC23）+ `.sent` 标记防重复上传（AC22）+ 进程退出 flush（AC21）
- `collector.py`：会话/span 注册表与全部采集 API（agent/llm/tool/skill/mcp/cron）
- `hooks.py`：QwenPaw 运行时生命周期 Hook（agent 根 span、channel、错误）
- `middleware.py`：AgentScope 工具中间件（tool span、exit code、错误）
- `patches.py`：LLM / MCP / 子 Agent / Skill / Cron 运行时补丁（可逆）

## 测试

```bash
python3 -m unittest discover -s test/UT/extensions/observation/qwenpaw -p '*_test.py' -v
```
