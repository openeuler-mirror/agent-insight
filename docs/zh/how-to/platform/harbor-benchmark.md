# 部署 Harbor Benchmark

平台需要 Python 3.11 或更新版本。默认 API 镜像包含 Python 3.12 和 Harbor 0.27.0。执行 Benchmark 的设备需要可用的 Docker。先配置 OpenCode、xiaoO 或 JiuwenSwarm 和模型凭据，再[安装常驻客户端](client-install.md)。安装器会准备 Harbor。

[自定义 Benchmark 与题集验证](../evaluation/develop-benchmark.md)

使用[部署脚本](deploy.md)时，平台自动准备题集存储、任务签名密钥和服务端 Harbor Python。在线部署默认在后台导入 SWE-bench Verified，可直接跳到[自动导入评测集](#自动导入评测集)。单机离线包默认使用空清单，可通过 `EVALUATION_HARBOR_IMPORTS` 指向容器内的本地清单。

## 手动导入本地题集（可选）

从已获得的 Harbor Task 目录生成只读评测集清单。SWE-bench Verified 可以使用 Harbor 下载后的本地题集目录，并用 `--hub swe-bench/swe-bench-verified` 登记来源并校验题号。将示例日期替换为发布该数据集版本的时间。

```sh
python3 extensions/evaluation/benchmarks/harbor/job.py manifest /path/tasks /path/harbor-store \
  --id swe-bench-verified --name 'SWE-bench Verified' --revision 1 \
  --created-at '2026-01-01T00:00:00Z' --hub swe-bench/swe-bench-verified > /path/benchmark.json
```

设置 `EVALUATION_BENCHMARK_MANIFEST` 指向生成的清单。将示例中的 `/path/harbor-store` 替换为平台题集目录，或设置 `EVALUATION_HARBOR_STORE` 指向对应的持久目录。容器内须能访问这两个路径。由单个部署进程执行仓库的数据库升级流程。跨主机的实例共用外置事务库、ClickHouse、`EVALUATION_HARBOR_STORE` 中的冻结题集和平台产物存储，使用相同的签名密钥和题集配置。设备重连使用原来的设备身份和本机持久目录。可通过 `EVALUATION_HARBOR_PYTHON` 指定平台的 Python。

已有 Harbor Job 部署先更新执行设备的常驻客户端，再更新平台打包服务。平台的 `EVALUATION_HARBOR_TASK_MAX_EXTRACTED_MIB` 默认是 64，支持 1 至 256 的整数。该值限制单题包解包后的大小，包含派发元数据。单题另有 10,000 个归档条目上限。整 Job 压缩包最多 1 GiB，解包后最多 4 GiB。旧的 `dispatch-bundle`、`prepare-answer`、`answer-bundle` 和 `receive-bundle` 已退役，实验入口统一使用 Harbor Job。

## 自动导入评测集

如需为在线部署配置其他评测集，将仓库中的 [五个评测集示例](../../../../deploy/config-examples/benchmark-datasets.example.yaml) 复制为部署目录下的 `config/benchmark-datasets.yaml`。源码和镜像启动脚本都会读取这份清单，启动和升级时保留用户文件。镜像启动脚本将部署目录下的 `config` 只读挂载给 API，容器读取 `/config/benchmark-datasets.yaml`。

平台优先读取 `EVALUATION_HARBOR_IMPORTS` 显式指定的清单，然后查找部署目录的默认清单。在线部署两处均未配置时使用内置清单。要关闭自动下载，可在清单中写入 `[]`。源码启动时，显式相对路径以部署目录为准。镜像启动时，显式路径应指向容器内可读的文件。清单无法读取或解析时，启动失败并报告路径和原因。自定义清单覆盖内置清单，示例已包含 SWE-bench Verified。手工 Benchmark 清单可并存，同一题集 ID 由手工清单优先使用。

配置的顶层是评测集条目列表，支持 JSON、`.yaml` 和 `.yml`。每个条目使用稳定的 `id`，指定 `hub` 或 `source`。`autoImport: true` 随服务启动导入，`false` 在用户第一次从实验向导选中时导入。可选的 `description` 最多 200 个字符，填写后在评测集卡片展示介绍，卡片显示前 120 个字符。修改介绍后重启 API 生效，已发布版本继续复用。单个条目格式有误时，服务报告其序号并继续处理其余条目。

本地 `source` 的相对路径以清单文件所在目录为准，`~` 和 `~/…` 指向 API 进程用户的主目录。使用默认清单时，可将本地 Task 目录放在 `config` 下，以便两种部署读取同一个相对路径。配置其他位置时，镜像部署需提供对应挂载。若已发布题集因共享存储缺少快照变为不可用，恢复原版本的快照目录即可。

容器部署内置 Harbor CLI。[源码启动](deploy.md#源码安装)时会检查并按需安装服务端 Harbor，评分和数据集导入共用该环境。可通过 `EVALUATION_HARBOR_CLI` 指定导出命令。本地目录导入只需要平台 Python。

平台启动后在后台导入。实例共用导入租约、下次重试时间和发布清单。下载并校验成功后，题集出现在现有评测集列表。相同来源和 ID 在重启后复用已冻结的版本，旧版共享目录中已有的清单校验后也会登记入库。变更来源时配置新 ID。手工清单可以和自动导入条目同时使用，ID 需要独立。

导入中的状态在实验向导的题集选择器查看。发布后可在「评测数据集」按 Benchmark 筛选。官方评估器按题集命名，出现在「评估器」的「预置评估器」中，并在实验向导选择该题集时自动绑定。

通过 `source` 导入本地 SWE-bench Verified 子集时，设置 `benchmarkKey: "swe-bench/swe-bench-verified"`。平台校验题号后启用镜像和评分依赖故障识别。没有来源标记的本地题集如果与官方 500 个题号完全一致，平台会在下次派题时自动识别，已有题集无需重新导入。题号可以使用原始格式，也可以带 `swe-bench/` 前缀。

Hub 导出包或 `source` 目录根部有 `dataset.toml` 时，导入器按 `[[tasks]]` 的顺序建立 Case。每项用 `组织/题名` 和 `sha256` 摘要固定题包，导出的题包须位于根部以题名命名的直属目录下。缺题、题名冲突或摘要不符时，导入失败。没有 `dataset.toml` 的目录按现有 Task 布局导入。

清单和 `[[files]]` 声明的文件随题集冻结。带 `metric.py` 的题集通过各题的 Verifier 逐题评分，报告使用平台现有汇总规则。每题仍需有根目录 `instruction.md`，并满足逐题派发和评分的其他要求。

## 准备执行设备

常驻客户端启动时检查 Harbor 和 Docker，运行中随设备心跳约每 60 秒复查并更新执行能力。普通实验只检查 Harbor 库，Benchmark 还需要兼容的命令行、ATIF 转换依赖和 Docker。实验向导的环境检查会验证所选 Agent 和模型，检查和作答期间均不会安装 Harbor。

部署新版时应用事务库迁移，并更新需要运行新实验的常驻客户端。支持环境检查的客户端重新连接后会登记该能力，实验向导据此判断能否发起检查。

同一台执行设备可以同时处理多项环境检查和多个 Harbor 实验。实验里的并行数控制本次实验内同时运行的用例数量。向导会区分等待执行机接单和正在检查。先更新平台实例，再更新常驻客户端，使客户端可以验证平台返回的 OTLP Trace 接收回执。新客户端连接旧平台时沿用串行派单。

常驻客户端安装包内含对应版本的执行脚本。使用自定义脚本时，可以通过 `DEVICE_HARBOR_JOB_SCRIPT` 指向同版本的 `job.py`。非默认模型端点可按 Harbor 运行环境配置 `HARBOR_MODEL_API_KEY_NAME` 和 `HARBOR_MODEL_BASE_URL`，执行设备同时提供实际的模型环境变量。

常驻客户端使用登记时取得的采集 Key。直接运行客户端程序时，可通过 `DEVICE_HARBOR_CAPTURE_KEY` 提供同项目的采集 Key。设备通过现有 OTLP Trace 入口上报，并把 Trace ID 关联到对应的 Case Run。自动创建的 Harbor 环境包含 OpenCode 的 ATIF 转换依赖 `harbor-atif2otel`。客户端在复用已有环境前会验证 ATIF 转换和 OTLP 编码依赖。已有环境缺少依赖时，请在同一个 Python 环境补全依赖，或指定兼容环境后重新登记。JiuwenSwarm 企业版默认沿用 Worker 的遥测配置。多个平台共用 Worker 时可[按实验来源注册会话路由](client-install.md#多个平台共用九问企业版-worker)。平台仍按会话和请求编号关联 Trace。企业版 Harbor 会话的目录提示使用答题容器的默认工作目录。升级此集成时，执行端、企业工具桥和 Rail 需使用同一版本。

JiuwenSwarm 个人版使用设备上已配置的模型。客户端先尝试将设备上的 Python 虚拟环境只读挂载到题目容器。如果虚拟环境的 Python 软链接在容器内失效，客户端会尝试用镜像中主、次版本相同的 Python 加载设备上的依赖，并验证 JiuwenSwarm 版本、命令行入口和 NumPy。验证通过后，同一任务镜像的用例复用这套挂载。

无法挂载时，客户端先查找与已安装九问版本和目标架构匹配的运行时缓存。缓存未命中时，客户端依次尝试设备 `PATH` 中与目标 Linux 架构兼容的 uv、Docker 本地缓存中带官方仓库摘要的 `ghcr.io/astral-sh/uv` 镜像，最后才使用指定摘要的默认 uv 镜像。客户端在构建容器中检查 uv 所需命令和参数，无需在宿主机安装指定版本的 uv 或 Docker Buildx。

首次构建仍需要 Ubuntu 构建镜像、Python 和 Python 软件包。缺少构建镜像时需要访问 Docker Hub，缺少可用的 uv 时需要访问 GHCR。运行时构建成功后可供后续实验复用。

平台和客户端更新后，新 Job 的 Trace 可在客户端后台补传。临时上传失败时，队列在设备本地保留，客户端重启后继续，最长重试七天。官方评测先完成，链路补回后自动重试因缺少链路证据而未计分的追加评估项。部署时先更新平台，再更新常驻客户端。

OpenCode 的 Harbor Trace 在「任务内容」优先显示根 Span 中的题目指令，缺少时读取最早的模型用户输入。两处都缺少输入时显示 `OTel Session`。「Agent」显示实际使用的 Agent，例如 `build` 或 `plan`。若已有 Trace 的任务内容显示为 `opencode`，可在更新服务端后运行部署流程中的观测迁移，使用已上报的 Span 重建摘要。

升级后的执行客户端在 OpenCode 和 xiaoO 的上报中声明实际框架。链路树从已采集的任务指令或模型输入显示一条 USER 节点。平台能从旧报文保留的字段恢复节点类型、工具详情和 Token，已有 Case 链接可以继续打开对应 Trace。部署后可运行 `npm run observation:migrate`，为已索引的 Harbor Trace 重建 Token 摘要。JiuwenSwarm 个人版在主 Agent 下显示同一执行主体的调用和迭代，步骤和推理过程保留在时间线中。

常驻客户端自带 SWE-bench Verified 的 SWR 基础镜像仓、GitCode Raw 规则和公共 PyPI 下载源。评分器优先从 GitCode 读取依赖文件，失败时限时回源。可通过 `DEVICE_HARBOR_MIRRORS` JSON 文件覆盖规则，在 `common` 中设置 `pypiIndexUrl`、`uvReleaseBaseUrl` 和 `pythonInstallMirror`，在 `datasets` 中按 Hub 名称设置 `dockerImageRepositories` 或 `githubRawTemplate`。`null` 关闭指定公共默认值，空数组关闭题集基础镜像仓，空字符串关闭题集 Raw 镜像。已有 `harbor-verifier.json` 的 Python 包源继续优先用于评分。

使用 OpenCode 时，选择执行客户端上报的具名智能体，例如 `build` 或 `plan`。只保存了通用入口 `opencode` 的旧实验仍可查看结果。再次执行时，请新建实验并选择设备上的具体智能体。选中具体 OpenCode v2 智能体时，客户端从 OpenCode 读取模型、命令、Skills、插件、MCP 和权限，在题目沙箱挂载该智能体的配置和匹配版本的运行时。若客户端程序无法直接在 Linux 沙箱运行，客户端会获取同版本、匹配沙箱架构的 Linux 程序。缺少配置或匹配版本时停止执行。

xiaoO 使用本机密钥文件或当前选中配置引用的密钥变量，准备检查和实际运行读取相同来源。Harbor 在沙箱中用逐题采集 Hook 替换本机的 Insight 上报 Hook，Trace 由常驻客户端统一回传并关联 Case。

OpenCode 的提供商目录为空时，客户端仍可按已配置的内置提供商标识从本机凭据库导出模型 Key，供 Harbor 沙箱完成认证。普通实验由本机 OpenCode 直接读取本机凭据库。

JiuwenSwarm 个人版默认连接本机 `ws://127.0.0.1:19000/ws`，可用 `AGENT_INSIGHT_JIUWEN_WS_URL` 指定其他地址。在 Linux 上，客户端通过监听端口识别 `jiuwenswarm-personal-gateway.service`，从正在运行的 Gateway 定位 venv 和数据目录。执行账号需要能读取 Gateway 的进程信息。容器部署可通过 `AGENT_INSIGHT_JIUWEN_CONTAINER` 显式指定，也可以沿用本机端口匹配。已有通过 `PATH` 安装的个人版仍可使用。

JiuwenSwarm 企业版使用所选 Agent 的已登记企业账号检查和准备工具中继。只有兼容的中继已就绪，客户端才通过准备检查。如果需要企业宿主机管理员操作，通过现有认证下载入口 `/v1/platform/install-assets/jiuwen-enterprise-admin` 获取管理包。在企业部署机解压后，以有管理权限的账号执行 `python3 install-jiuwen-enterprise.py <企业部署目录> --agent-id <所选 Agent ID>`。

## 新建 Harbor 实验

进入 **评估与实验 → 实验 → 新建实验 → 基于数据集评测**。选择智能体、主机和模型，保留「不指定 Skill」。在「评测数据集」打开 Harbor 基准测试卡片，建议先勾选一道题。

```mermaid
flowchart TD
    A["选题，按需启用可靠性评测"] --> B{"下一步 · 环境检查通过？"}
    B -->|否| C["修复环境或返回上一步调整执行配置"]
    C --> A
    B -->|是| D["保留官方评分，按需加选评估器"]
    D --> E["确认并提交"]
    E --> F["在用例表查看进度、得分和执行轨迹"]
```

执行设备领取一个 Job，通过 WebSocket 回报进度。每道题完成后，设备独立通过 HTTP 上传 Trial 产物，再通过 WebSocket 提交产物引用。同一常驻客户端在所有 Job 间共享 4 个 Trial 回传名额。某题临时上传失败时单独重试，其他已完成题继续回传和评分。旧 Case 被拒绝的结果保存在设备工作目录旁、以 `.rejected-trials` 结尾的私有目录中，可按运维保留策略清理。从 HTTP 回调迁移到 WebSocket 回报时，先更新平台实例。客户端每次连接时协商派单能力，连接旧平台时回退到串行领取。平台继续接收现有 HTTP 结果回调。

点击用例的执行进度可查看各阶段状态。客户端接单后，用例显示「等待执行」。单题启动后，报告和单题详情显示「作答与评分中」，直到客户端开始上传结果。如果作答中断但评估器仍产出了可核验的分数，用例保留该分数，并在详情中说明作答异常。有效的 0 分计入均分。

平台连接切换时，同一设备可在租约内继续原 Job。如果执行租约提前到期，平台保留已收到的 Trial 结果，并将未完成的题在原设备上排队恢复一次。恢复仍使用原实验和 Job ID，每道补跑题使用新的 Case Run。超时、取消和恢复后再次中断的题可从现有报告查看。

### 追加评估器

设备需要开启轨迹上报。在「选择评估器」中，支持追加评分的题集可加选无需参考答案的内置评估器。未启用可靠性评测时还可加选已发布的自定义评估器。创建实验时固定自定义配置、版本和关联的评分用 Skill。

平台等待对应用例的轨迹索引完成，最多等待两分钟。索引就绪后，同一次作答的追加评估器共用一个服务端评分沙箱和同一份轨迹快照，分别记录分数。单项重评沿用原作答和轨迹，只重跑选中的评估器，官方分数保持不变。

## 导入历史实验

先准备旧 PostgreSQL 或兼容的 openGauss 一致性备份、旧制品目录和冻结题集目录。将冻结题集放在新版 `EVALUATION_HARBOR_STORE/datasets`，保留目录名和文件内容。使用 `LEGACY_HARBOR_DATABASE_URL` 和 `LEGACY_HARBOR_ARTIFACT_DIRECTORY` 指向旧库和制品备份。账号映射 JSON 为数组，每项包含 `legacyWorkspace`、`legacyOwner`、`projectId`、`workspaceId` 和 `principalId`。如果设备身份发生变化，可附加 `clients` 对象，键值分别为旧、新客户端 ID。

```sh
node --import tsx tools/migrate-harbor-history.ts /path/owner-map.json
node --import tsx tools/migrate-harbor-history.ts /path/owner-map.json --apply
```

先用第一条命令核对实验、Case 数、缺少快照的题数和 `missingEvaluators`。第二条命令使用新版数据库和制品配置写入，保留原 `bexp_` 链接、当前 Case 的官方和追加评分、原始指标、人工修正、评论与制品。仅当题目快照通过校验且自定义评估器定义齐全时，才能按同一配置重跑。旧备份若只保存了 Skill 哈希，预览会报告缺少对应评估器定义。已导入的实验可以用同一份备份再次执行 `--apply`，补齐可用定义并保留新版已写入的反馈。未映射的历史评论作者以旧账号标识显示。

运行 `node --import tsx --test test/ST/evaluation/harbor-job.test.mjs test/ST/evaluation/harbor-recovery.test.mjs` 验证逐题回执、WebSocket 心跳续租和跨进程接管。接管测试默认使用临时 SQLite。也可通过 `HARBOR_TEST_POSTGRESQL_URL` 或 `HARBOR_TEST_OPENGAUSS_URL` 指定对应引擎的专用空库，该测试会执行事务库迁移。

## 在 Benchmark 作答时使用 Skill

新建实验时，指定 Skill 版本或选择「不启用此 Skill」后，基准测试卡片会禁用。要运行 Harbor，请返回「评测方式」改为「不指定 Skill」。这会沿用智能体自身配置，仍可能加载已有的 Skill。

要比较两个指定版本，请用同一份普通问答评测集[分别运行两个实验](../evaluation/skill-experiments.md#比较两个版本)，然后在实验列表设定基线，点击「实验对比」。

历史 Harbor 分组实验仍可查看。报告按组展示 Skill 版本或未启用状态、均分和已评分题数。配对分差仅统计两组都有分数的题目，取每题 B 组减 A 组的平均值。各组使用独立的作答、轨迹和评分沙箱。

## 可靠性实验

在「评测数据集」打开 Harbor 题集后，勾选「可靠性评测」，选择扰动类别和小类，核对预计运行次数后点「下一步」。每道题生成重复的无扰动基线，以及所选小类的扰动运行。并行数控制同一实验内同时执行的试次。题包没有声明智能体时限时，使用向导填写的作答时限。

执行设备需要 Docker、兼容的 Harbor 和所选 Agent 的可用运行环境。使用与平台配套的常驻客户端。可靠性环境检查会核验客户端的可靠性协议和扰动目录版本，并检查框架适配器。支持具体的 OpenCode v2 Agent、xiaoO、JiuwenSwarm 个人版和带可靠性 Rail 的 JiuwenSwarm 企业版。设备更新后重新执行环境检查。

报告顶部显示总体可靠性和一致性、鲁棒性两个分项。追加评估器的分数显示在用例表中，可按扰动大类或小类筛选运行。在鲁棒性页可查看每个小类的基准及扰动答对数、可比较题数和表现保留率。可比较题同时具备有效的二元基线和有模型反馈证据的有效扰动结果。只有明确对错判定的评分进入答对率和答案一致性。工具使用一致性、操作顺序一致性和用时一致性按各自可用的工具记录或作答用时计算。仅含其他数值指标的评分保留在 Case 中，显示为「不可比较」。有无效步骤评分的 Trial 的评分不进入统计。在 Case 详情打开可靠性证据，检查扰动是否触发、模型是否收到反馈以及 Hook 检查的原始诊断。

下图对同一条订单任务做了基准运行、基准复测和一次工具超时扰动。总体可靠性为 95.0%。屏幕较窄时，横向滚动查看右侧六个评估器的分数。

![订单任务的三次运行、总体可靠性及六个追加评估器的分数](../../../images/harbor-reliability.png)

点击「执行进度」列的状态，查看调度、作答、评分和结果回传进度。已有执行链路时，点「查看执行链路」回到对应轨迹。

![基准运行的执行进度和执行链路入口](../../../images/harbor-progress.png)

## 普通实验的服务端评分

先升级服务端，再启用新版设备。服务端评分需要 Harbor 0.27.0、Docker CLI 和部署平台所用的 Docker。所有使用普通实验评估器注册表的任务（包括存量设备回执、历史 Trace 和重评）均需要评分环境。缺少镜像、Docker 或隔离能力时会报错，不回退到宿主机判分。

API 和评分镜像共用 `evaluation-runtime` 构建阶段，包含 Node.js 22 和 Python 3.12。只有 API 镜像包含 Harbor 和 Docker CLI。两个镜像由同一个 Docker 守护进程管理时，摘要相同的镜像层只需下载一次。

评分镜像单独构建，与 API 和 Web 共用 Dockerfile。运行环境版本独立维护在 `extensions/evaluation/benchmarks/harbor/verifier-runtime.json`。只构建本机评分镜像可执行以下命令。

```sh
version=$(python3 -IB deploy/images/verifier_version.py) &&
arch=$(docker version --format '{{.Server.Arch}}') &&
docker buildx build --platform "linux/$arch" --load -f deploy/images/Dockerfile --target harbor-verifier -t "agent-insight-verifier:$version-$arch" .
```

从仓库下载或为团队发布镜像，见[准备评分镜像](deploy.md#准备评分镜像)和[发布评分镜像](deploy.md#发布评分镜像到仓库)。

用 `bash scripts/start-image.sh` 启动时，脚本自动加载 `deploy/compose/harbor-verifier.yaml`、识别本机 Docker 套接字和容器内的组 ID，并核对 Docker 实例标识。直接运行 API 时，设置 `EVALUATION_HARBOR_PYTHON`，确保 API 账号可以使用部署用的 Docker CLI。

**权限边界。** API 能管理该 Docker 上的所有容器。在常规 Linux Docker 上，此权限相当于[宿主机 root 权限](https://docs.docker.com/engine/install/linux-postinstall/)。只使用可信 API 镜像。评分容器不挂载套接字，以 UID 1000 运行，根文件系统只读，禁用全部 Linux capabilities 和提权。

- `EVALUATION_HARBOR_VERIFIER_IMAGE` 未设置或留空时，API 使用[随附的 SWR 仓库配置](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json)。配置可信仓库名（如 `registry.example.com/team/agent-insight-verifier`）时，API 按运行环境版本和自身架构补全标签。显式标签或摘要保持原样。每道题使用独立、禁网的容器，限制为 1 CPU、512 MiB 内存和 96 个进程。评估器模型使用服务端配置的模型接口，长期凭据只在服务端保存。
- `EVALUATION_HARBOR_GRADING_CONCURRENCY` 默认每个 API 进程 4 道题，取值 1～64。多实例部署按总容量分配。
- `EVALUATION_HARBOR_TRACE_WAIT_MS` 默认 120000。v5 回执需要轨迹时才等待索引，超时后仅缺证项不评分。普通文本评分可直接使用已核验的回答。

API 启动后异步检查镜像。默认仓库或自定义仓库的镜像在本地缺失时，默认策略 `missing` 会拉取一次，失败只记日志。使用 `EVALUATION_HARBOR_VERIFIER_PULL_POLICY=never` 可禁用拉取。离线包固定使用 `never`，默认包含评分镜像。取消勾选「Harbor 评测沙箱」后无法使用服务端沙箱评分。

普通实验、Skill 实验和选了追加评估器的 Benchmark 在下发前检查评分环境。镜像仍缺失时按策略重试，同一 API 进程内的并发请求共享下载和自检。自检通过后按镜像 ID 复用结果。失败时检查页面提示，修复后重新启动实验。只用官方评分的 Benchmark 不依赖这个沙箱。多台执行机应使用相同的可信镜像摘要。

评分镜像只提供 Node.js、Python、OpenCode 和 libseccomp 等运行依赖。API 镜像和启用评分的离线包将 `verifier.mjs` 和 `skill_guard.py` 放在 API 中。源码部署在首次评分时用 esbuild 打包评分程序，并在当前 API 进程中缓存。仅修改评分代码时，更新并重启 API 即可复用兼容的运行环境镜像。

每次评分前，API 用 Docker 临时卷将这两个文件只读挂载到评分容器的 `/app`。容器无需访问 API 目录或 Docker 套接字。评分结束、失败或取消时，API 清理临时卷。

指定 Skill 的普通实验可在用例详情查看执行轨迹和各评估器的评分轨迹。轨迹关联期间，评分已可查看，页面会自动刷新。旧版实验保留了源 Trial 时，首次打开会尝试补查缺失的执行链路。旧评分没有评估链路时，可在确认需要更新分数后单项重评。

评估器 Skill 脚本与评分程序共用本题容器，每次调用使用独立进程组和临时目录。脚本保留 Seccomp、30 秒超时和 16 KiB 标准输出上限。Seccomp 不可用时拒绝执行。容器内各评估项之间没有独立的文件访问边界，建议只使用可信的评估器脚本。

## 客户端本机作答

**升级前先暂停下发任务，等旧设备完成作答和回执补传。** 服务端与 Linux、macOS 客户端需配套升级。服务端准备好评分沙箱后，重启新版客户端，确认设备已上报 `evaluation.execute` v5 再恢复派发。只有 v5 可以接收新评测任务。旧客户端需要升级。Benchmark 沿用原来的协议和沙箱。

普通实验的作答并发与评分并发分别控制。升级服务端时先按正常部署流程应用数据库迁移 `074-device-result-saved.sql`，再更新客户端。新版客户端在答案落盘后即可接下一题，后台补传回执。旧版 v5 客户端仍可在完整回执到达后释放作答名额。Trace 等待和评分均不占作答名额。可以将作答并发设为 1，延迟第一题回执，验证第二题能先出分且最终报告按原题序展示。

升级服务端时继续应用 `075-experiment-trace-links.sql`。普通实验出分后，如果 Jiuwen 的 Trace 还没到，服务端会在后台继续查找最多 120 秒，报告和用例详情会自动刷新。升级前有源 Trial 但缺少关联的 Jiuwen 用例也会补查一次。补挂不会重新作答或改分。因缺少轨迹而未出分的评估项，可在轨迹到达后单独重评。

固定设备和注册设备的普通实验、Skill 实验都由 Harbor 创建源 Trial。指定 Agent 时以实验选择为准。固定设备和通用 OpenCode 入口使用 `DEVICE_OPENCODE_AGENT` 指定的 Agent，缺省为 `build`。OpenCode v2 在 v5 的 `inventory` 中分别用 `multiTurn` 和 `skillSnapshot` 声明多轮会话和 Skill 快照能力。xiaoO 和 Jiuwen 使用本机已发现的 CLI 或网关。设备需要可用的采集器或原生会话追踪。

旧版命令不再下发。升级后客户端只补交已保存的旧回执，设备上未保存结果的旧命令按中断处理，避免重复调用工具。仍在服务端排队的旧命令无法由新版设备领取。历史结果可查询、重评。

取消普通实验（含指定 Skill 的实验）后，服务端会通知在线设备停止对应的 v5 命令。设备离线时，界面上的「已取消」只表示服务端已记录取消。设备重连并确认命令时，服务端会重新检查取消状态。验收时应同时核对实验状态、设备进程退出和报告无新增评分。只重启 API 不会取消实验。

**指定版本的 Skill 评测。** 选择已上报对应能力的在线设备。Harbor 按题注入平台固定的快照，无需提前安装被测 Skill。升级时请重新运行客户端安装命令，同步更新采集器。

- OpenCode v2 使用 `skillSnapshot`，在临时配置中注册快照并核对加载记录。
- xiaoO 使用 `xiaooSkillSnapshot`，通过项目目录注册快照，采集器记录 `skill` 工具的完整输出摘要。
- Jiuwen 个人版和企业版使用 `jiuwenSkillSnapshot`，要求网关提供 `read_file` 调用和完整返回内容。远程及企业版还需要支持 `file.upload_chunk`，文件随网关会话保存。共享 Skill 库保持不变。

服务端复核名称、版本和摘要。指定版本但缺少加载证据，或选择「不启用此 Skill」却检测到 Skill 加载时，该题执行失败。重评只复用已保存的证据。

**普通实验和 Benchmark 在登记设备时共用一份 Harbor。** 使用 `--token` 或 `--install-key` 的安装命令依次执行以下步骤。

1. 依次检查指定环境、`PATH`、`uv tool dir` 下的 Harbor 和旧客户端环境。可用 `AGENT_INSIGHT_BENCHMARK_RUNTIME` 指定含 `bin/harbor` 的虚拟环境，或用 `DEVICE_HARBOR_PYTHON` 指定解释器。
2. 未找到 Harbor 时，执行 `uv tool install harbor --with harbor-atif2otel`。两个包都不指定版本，安装后检查 CLI 和所需 Python 接口。同一系统用户连接多个平台可复用这份工具。已有 Harbor 但依赖检查失败且找不到其他兼容环境时，安装器会提示并保留原环境。可通过 `DEVICE_HARBOR_MIRRORS` 指定镜像配置。在线尝试最多 5 分钟。
3. 仅 Linux 在在线安装失败或缺少 uv 时，从同一平台下载 Python 3.12 和完整依赖包，校验 SHA-256 后离线安装。支持 x86_64 和 ARM64，要求 glibc 2.28+、tar 和 gzip。离线包使用平台随附的依赖，在该平台的客户端目录内独立安装。macOS 不下载平台包。

Harbor 安装总时限为 15 分钟。通过校验后才启用新环境。失败时检查安装日志、软件源、平台连通性和目录权限，修复后重新运行安装命令。普通实验另有 60 秒检查环境，作答独立计时。离线包只覆盖 Harbor，模型服务、Agent、Benchmark 镜像和数据仍需提前准备。

**平台如何提供离线包？** 源码部署和 Docker 镜像构建都通过 `deploy/collectors/build-client-install.mjs` 生成两种架构的压缩包。构建机首次需要访问 GitHub 上的 python-build-standalone 发布文件和 files.pythonhosted.org。依赖按 `deploy/collectors/harbor-runtime.lock` 校验，缓存位于 `${XDG_CACHE_HOME:-~/.cache}/pip/insight-harbor`。仓库仅保存脚本和锁文件。自定义 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 时，使用 `node deploy/collectors/build-client-install.mjs <空目录>` 重新生成整套安装产物并切换目录。

普通实验的本机作答无需 Docker。客户端沿用设备上的 Agent，不安装或升级 Agent。本机任务使用当前用户权限，独立工作目录不提供系统级隔离。

成功后在 `$DEVICE_CLIENT_STATE_DIRECTORY/harbor-native/<scope>/trial-*/` 保留题面、回答、Harbor 原始结果和 `complete.json`。回答摘要、源 Trial 记录和产物清单随回执上传，复用设备持久化队列补传。服务器从 Trace 或 Jiuwen 会话回执提取回答并核验 SHA-256。工作目录、可执行程序和模型凭据不随回执上传。设备端成功归档仍需自行管理留存时间和磁盘空间。

### 验证普通实验

在已构建评分镜像且可访问本机 Docker 的测试机上运行。将两个路径替换为测试用解释器与 OpenCode v2 程序。用例使用本地模拟模型接口，覆盖源 Trial 恢复、历史快照、单项重评、脚本限制和缺镜像失败。

```sh
export DEVICE_HARBOR_PYTHON=/path/to/harbor/bin/python
export INSIGHT_TEST_OPENCODE_V2=/path/to/opencode
export INSIGHT_TEST_HARBOR_VERIFIER_IMAGE="agent-insight-verifier:$(python3 -IB deploy/images/verifier_version.py)-$(docker version --format '{{.Server.Arch}}')"
node --import tsx --test test/ST/evaluation/harbor-job.test.mjs test/ST/evaluation/harbor-recovery.test.mjs
```
