---
title: "Harbor Benchmark 部署与验收"
description: "配置题集、启动平台、接入执行客户端，并用一道题检查评分和链路。"
keywords: ["Agent Insight", "Benchmark", "Harbor", "部署", "验收"]
changefreq: monthly
---

# 准备 Harbor Benchmark 运行环境

使用 OpenCode、xiaoO 或 JiuwenSwarm 都可以运行 Benchmark。按下面四步部署，在第 3 步选择你要评测的 Agent。

## 1. 准备平台并配置题集

先完成 Storage Core 部署和数据库就绪检查。[Storage Core 部署](../../platform/storage-core.md#配置数据库并一键安装)

在**平台主机**准备 Python 3.11 或以上版本和持久化数据目录。使用 Harbor Hub 时，确认平台主机能访问 Hub。源码部署请从仓库根目录运行 `npm install`。[源码安装说明](../../../../../README.md)

默认会在启动时从 Harbor Hub 导入 **SWE-bench Verified**。登录后即可在「评测数据集」选择它，无需配置发布账号。需要增减题集时，先编辑 `config/benchmark/platform.local.yaml`，再运行 `npm install`。覆盖文件会替换整个题集列表。要保留默认题集，请一并写入。

- **Harbor Hub 题集**填写 `hub`，支持 `组织/题集` 或 `组织/题集@版本引用`。下面的 `harbor/hello-world` 只有一道题，可用于验证 Hub 导入。[Harbor Hello World](https://hub.harborframework.com/datasets/harbor/hello-world/latest)
- **本地题集**填写 `source`，指向平台主机上的 Task 目录。

下面保留了默认题集。要添加其中一个示例，取消对应三行配置的注释。本地题集还需要换成实际路径。

```yaml
benchmarks:
  datasets:
    - name: SWE-bench Verified
      hub: swe-bench/swe-bench-verified
      autoImport: true

    # 可选：追加一个 Harbor Hub 单题示例
    # - name: Harbor Hello World
    #   hub: harbor/hello-world
    #   autoImport: true

    # 可选：追加一个本地题集
    # - name: 自定义 Benchmark
    #   source: /path/to/harbor-tasks
    #   autoImport: true
```

自动导入支持导出为标准单步 Harbor Task 目录的题集。若导出包根目录带有 `dataset.toml`，当前入口会拒绝导入。只想手动导入一道本地 Task，可以用接入指南里的导入命令。[本地 Task 导入](onboard-custom-benchmark.md) · [SWE-bench Verified 配置](deploy-swe-bench.md)

启用了 Hub 自动导入时，用之后启动平台的同一账号运行 `npm install`，即可提前准备平台的 Harbor CLI。首次下载时会复用托管运行时或 `PATH` 中的兼容 CLI，并在缺少兼容版本时准备托管运行时。需要安装时，请让平台账号能使用 `uv` 或 Python 3.12+ 并访问软件包源。题集已登记且快照完好时会直接复用。

## 2. 启动平台并确认导入

在平台仓库根目录运行以下命令。启动时平台会导入 `benchmarks.datasets` 下标记为 `autoImport: true` 的题集。

```sh
bash scripts/start.sh
```

打开平台页面并登录。默认端口为 `3000`。要长期更换端口，请在 `~/.agent-insight/.env`（自定义安装目录时为 `$AGENT_INSIGHT_HOME/.env`）设置 `AGENT_INSIGHT_PORT` 后重新启动。

在「评测数据集」打开目标题集，核对题数和任务标识。安装执行客户端后，按第 4 步用一道题确认能作答和评分。[单题验收](#4-用一道题验收)

### systemd 直接启动 Web

Web 单元直接运行 standalone `server.js` 时，为它启用独立的[题集导入单元](../../../../../deploy/systemd/agent-insight-benchmark-import@.service)。导入任务随 Web 启动，等待 Web 单元启动后运行。下载或登记失败会记录在导入单元日志里，Web 可继续提供服务。

以 `agent-insight-web.service` 为例，安装模板后编辑实例 `agent-insight-benchmark-import@agent-insight-web.service` 的 drop-in。用实际 Web 单元名替换示例中的 `agent-insight-web`。

```bash
sudo install -m 0644 deploy/systemd/agent-insight-benchmark-import@.service /etc/systemd/system/
sudo systemctl edit agent-insight-benchmark-import@agent-insight-web.service
```

在 `[Service]` 中将 `User`、`WorkingDirectory` 和 `PATH` 配成实际的运行账号、已安装 Node 依赖的源码目录以及 Node 路径。使用与 Web 一致的 `AGENT_INSIGHT_HOME`。若 Web 显式设置了 `AGENT_INSIGHT_CONFIG_DIR`、`AGENT_INSIGHT_STORAGE_CORE_URL` 或 `AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE`，在导入单元里也设置相同值。如果 Web 通过 `BindReadOnlyPaths` 读取 `.env` 或 Core 控制密钥，导入单元也要配置对应挂载。部署后先确认 Core 版本包含平台预置题集登记接口。

```bash
sudo systemctl enable agent-insight-benchmark-import@agent-insight-web.service
sudo systemctl start --no-block agent-insight-benchmark-import@agent-insight-web.service
journalctl -u agent-insight-benchmark-import@agent-insight-web.service -n 50
```

### 导入失败时重试

如果题集未出现，在平台启动日志中搜索 `[Harbor 自动导入]`。若提示缺少 Harbor CLI，先修正安装条件并重新运行 `npm install`。修正配置、目录或 Hub 连通问题后，在平台仓库根目录运行以下命令，再刷新「评测数据集」。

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
| JiuwenSwarm 个人版 | 启动个人版 Gateway 并配置模型。[个人版评测配置](#配置-jiuwenswarm-个人版用于-benchmark-评测) | 选 `jiuwenswarm`。 |
| JiuwenSwarm 企业版 | 用执行客户端已有的企业账号登录，确认该账号获授权使用目标 Agent。[首次运行与问题处理](#配置-jiuwenswarm-企业版-harbor-agent) | 选该账号获授权的企业 Agent 名称。 |

使用 OpenCode 或 xiaoO 时，请确认沙箱能访问模型地址。评测用户插件、Hook 或 MCP 时，再检查题目镜像中是否具备它们需要的命令。[OpenCode 运行要求](../../../reference/evaluation/benchmark-protocol.md#本机-opencode) · [xiaoO 运行要求](../../../reference/evaluation/benchmark-protocol.md#本机-xiaoo)

## 4. 用一道题验收

新增题集时，先用一道代表题确认执行机能启动题目环境、运行所选 Agent，并且 Verifier 能产出数值评分。单题包须符合派发大小限制。[Task 要求和大小限制](../../../reference/evaluation/benchmark-protocol.md#数据集导入与执行)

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

## 配置 JiuwenSwarm 个人版用于 Benchmark 评测

启动个人版 Gateway，配置一个名称唯一、带可用 API Key 的 OpenAI 兼容或 Anthropic 模型。确认模型地址从题目沙箱可达。若使用自定义 Gateway 地址，在执行客户端环境中设置 `AGENT_INSIGHT_JIUWEN_WS_URL`。

用运行客户端的账号确认 PATH 中能找到 `jiuwenswarm-process`；个人版装在本机容器时，可用 `AGENT_INSIGHT_JIUWEN_CONTAINER` 指定容器。在实验向导选择 `jiuwenswarm` 和已配置的模型，按第 4 步验收。

## 配置 JiuwenSwarm 企业版 Harbor Agent

选择客户端上报的企业 Agent 和模型，然后启动实验。打开首个 Case 的「执行进度 → 准备执行环境」查看结果。客户端会检查工具桥和所选 Agent 的 Rail，已就绪时直接开始作答。同机部署且客户端具备管理权限时，它会在这里准备缺少的组件。标准单机 Docker 部署会从企业共享卷所在容器的网络查询私网入口，并从 Worker 验证连通性。

如果准备失败，请按 Case 中的提示处理。

- **需管理员协助**。在能管理企业集群和 systemd 的宿主机上进入企业部署目录，准备现有的 `insight/client/jiuwen-enterprise.json`，由获授权管理扩展的账号操作。设置 `INSIGHT_URL` 为平台地址，如下载需要认证，设置 `INSIGHT_API_KEY`。复制 Case 给出的管理员命令，完成后重试该 Case。该命令会携带本次选择的 Agent ID。升级已有工具桥时请选择空闲时段。
- **自定义网络或多个网关**。在同一条命令末尾追加 `--rail-url` 和已转发到工具桥的私网地址。确认所有目标 Worker 均能访问。
- **执行客户端与工具桥分机**。将部署目录中的 `insight/client/harbor-enterprise.json` 安全分发到受信执行客户端的 Insight 数据目录下的 `client/`，将其中的 `url` 配为客户端可访问的 HTTPS 工具桥入口，设置文件权限为 `600`，再重试。

在实际运行该 Agent 的 AgentServer 环境启用 JiuwenSwarm 采集后，可以从 Case 打开正式作答的 Trace。
