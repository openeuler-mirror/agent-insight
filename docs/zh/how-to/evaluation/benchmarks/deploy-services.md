---
title: "Harbor Benchmark 部署与验收"
description: "启动平台、导入题集、接入执行客户端，并用一道题检查评分和链路。"
keywords: ["Agent Insight", "Benchmark", "Harbor", "部署", "验收"]
changefreq: monthly
---

# 准备 Harbor Benchmark 运行环境

使用 OpenCode、xiaoO 或 JiuwenSwarm 都可以运行 Benchmark。按下面四步部署，在第 3 步选择你要评测的 Agent。

## 1. 启动平台

先完成 Storage Core 部署和数据库就绪检查。源码部署按同一平台配置启动 Web 与 Core。 [Storage Core 部署](../../platform/storage-core.md#配置数据库并一键安装)

在**平台主机**准备 Python 3.11 或以上版本和持久化数据目录。使用 Harbor Hub 题集时，还需安装 Harbor CLI，确认平台账号能运行 `harbor --version` 并访问 Hub。源码部署请先安装仓库依赖，再从仓库根目录启动平台。[源码安装说明](../../../../../README.md)

```sh
bash scripts/start.sh
```

打开平台页面并登录。默认端口为 `3000`；要长期更换端口，在 `~/.agent-insight/.env`（自定义安装目录时为 `$AGENT_INSIGHT_HOME/.env`）设置 `AGENT_INSIGHT_PORT` 后重新启动。

## 2. 确认题集已导入

管理员在 Storage Core 私有身份映射中，将 `__agent_insight_system__` 对应到目标题集工作区的部署账号，并确认该账号有 `read`、`write` 和 `publish` 权限。启动时按题集配置导入，工作区成员可在「评测数据集」选择已发布的题集。 [身份映射配置](../../platform/storage-core.md)

在「评测数据集」打开目标题集，核对题数，并搜索准备验收的任务标识。默认题集是 SWE-bench Verified。若要使用本地 Task 目录或调整 Hub 来源，按相应指南配置。[本地 Task 导入](onboard-custom-benchmark.md) · [SWE-bench Verified 配置](deploy-swe-bench.md)

如果平台已启动但找不到题集，在平台启动日志中搜索 `[Harbor 自动导入]`。按报错修正题集来源或网络，在平台仓库根目录执行以下命令，再刷新「评测数据集」：

```sh
node --import tsx scripts/benchmark/auto-import-datasets.ts
```

## 3. 安装或升级执行客户端

1. 在**执行机**准备 Docker 和 Python 3.12 或以上版本，也可使用能下载所需 Python 的 `uv`。用运行客户端的账号配好待测 Agent 和模型。用 `docker info` 确认该账号能访问 Docker。平台和执行机分开部署时，从执行机访问安装页使用的平台地址。
2. 在平台进入 **配置 → 客户端安装**，选择对应框架，在执行机运行页面生成的整条 curl 命令。升级时先更新平台；若新版本包含客户端或采集器更新，在相应执行机重新运行该命令。
3. 在「客户端配置」确认执行机在线。创建实验时，按下表选择「待执行 Agent」，然后在「配置作答」选择上报该 Agent 的客户端和模型。

| 使用的框架 | 在执行机准备什么 | 「待执行 Agent」怎么选 |
| --- | --- | --- |
| OpenCode | 用客户端账号确认本机 OpenCode v2 能运行，并配置好模型。 | 选客户端上报的主 Agent。Flask 5014 需要改代码，可选 `build`；评测规划能力时可选已上报的 `plan`。 |
| xiaoO | 用客户端账号确认本机 xiaoO 能运行，并配好要评测的模型。 | 选 xiaoO 客户端上报的 `defaultagent`。 |
| JiuwenSwarm 个人版 | 启动个人版 Gateway 并配置模型。[个人版步骤](#在任务沙箱运行-jiuwenswarm) | 选 `jiuwenswarm`。 |
| JiuwenSwarm 企业版 | 请管理员完成企业版配置，并将目标 Agent 授权给评测账号。[企业版步骤](#配置-jiuwenswarm-企业版-harbor-agent) | 选该账号获授权的企业 Agent 名称。 |

使用 OpenCode 或 xiaoO 时，请确认沙箱能访问模型地址。评测用户插件、Hook 或 MCP 时，再检查题目镜像中是否具备它们需要的命令。[OpenCode 运行要求](../../../reference/evaluation/benchmark-protocol.md#本机-opencode) · [xiaoO 运行要求](../../../reference/evaluation/benchmark-protocol.md#本机-xiaoo)

## 4. 用一道题验收

1. 创建实验，选择执行客户端、Agent、模型和一道题。例如从 SWE-bench Verified 选择 `swe-bench/pallets__flask-5014`。执行并发设为 `1`，点击「下一步」，环境准备通过后启动实验。
2. 打开 Case 明细，在「结果评测」查看 Benchmark 评估器的判定，并核对评分日志和提交物。Flask 5014 通过为 100 分，未通过为 0 分。若显示「评测失败」且无分数，打开「执行进度」查看失败阶段和原因。
3. 在「执行进度 → 客户端作答与评分」打开主 Agent 链路，核对题面和实际工具名。再从 Case 详情打开链路，确认两处 Trace ID 一致。若缺少链路，按上传指南排查。[链路上传与核对](deploy-swe-bench.md#准备链路上传)

若「准备执行环境」提示安装失败，在执行机查看 `~/.agent-insight/client/benchmark-runtime/setup.log`（自定义安装目录时替换 `~/.agent-insight`），修正报错后再次点击「下一步」。平台升级后需要回退时，按原部署方式恢复。[升级与回滚](../../platform/upgrade-and-rollback.md)

## 公共下载源

执行机需要使用指定 Python 包源时，在 curl 安装版的 `~/.agent-insight/config/executor.local.yaml` 中写入以下配置，将地址换成执行机和题目容器均可访问的包源。自定义安装目录使用 `$AGENT_INSIGHT_HOME/config/executor.local.yaml`；源码运行使用仓库的 `config/benchmark/executor.local.yaml`。已设置 `AGENT_INSIGHT_CONFIG_DIR` 时，在指定目录修改 `executor.local.yaml`。

```yaml
mirrors:
  common:
    pypiIndexUrl: https://mirrors.aliyun.com/pypi/simple/
```

需要为 SWE-bench Verified 配置 GitCode 和 SWR 时，按题集指南操作。[Verified 下载源](deploy-swe-bench.md#swe-bench-verified-下载源) · [公共镜像参数](../../../reference/evaluation/benchmark-protocol.md#下载源与并发配置)

## 在任务沙箱运行 JiuwenSwarm

启动个人版 Gateway，配置一个名称唯一、带可用 API Key 的 OpenAI 兼容或 Anthropic 模型。确认模型地址从题目沙箱可达。若使用自定义 Gateway 地址，在执行客户端环境中设置 `AGENT_INSIGHT_JIUWEN_WS_URL`。

用运行客户端的账号确认 PATH 中能找到 `jiuwenswarm-process`；个人版装在本机容器时，可用 `AGENT_INSIGHT_JIUWEN_CONTAINER` 指定容器。在实验向导选择 `jiuwenswarm` 和已配置的模型，按第 4 步验收。

## 配置 JiuwenSwarm 企业版 Harbor Agent

**企业部署管理员**在没有评测运行时操作。在能管理该集群和宿主机 systemd 的 Linux 主机上准备 Python 3.10+、Node.js 和 kubectl，进入新版 Agent Insight 仓库，将下列部署路径换成实际路径。

- **首次安装**：准备部署目录下的 `insight/client/jiuwen-enterprise.json`。将 `AGENT_ID` 设为已授权给评测用户的 Agent ID，将 `RAIL_URL` 设为 Worker 能访问且已转发到工具桥的私网地址，然后执行：

  ```sh
  python3 scripts/install-jiuwen-enterprise.py /path/to/jiuwenswarm-enterprise \
    --agent-id "$AGENT_ID" --rail-url "$RAIL_URL"
  ```

- **已有部署升级**：沿用现有配置执行：

  ```sh
  python3 scripts/install-jiuwen-enterprise.py /path/to/jiuwenswarm-enterprise
  ```

确认命令输出 `Ready: bridge v2, Rail enabled`，并核对就绪的 Worker 数。如果执行客户端与工具桥分机部署，把对应的 `harbor-enterprise.json` 安全分发到受信执行客户端。在实际运行该 Agent 的 AgentServer 环境执行安装页生成的 JiuwenSwarm 采集命令。

**普通用户**只需按第 3 步接入执行客户端。在实验向导选已授权的企业 Agent，按第 4 步核对评分和 Trace。
