# 部署 Harbor Benchmark

平台需要 Python 3.11 或更新版本。默认 API 镜像包含 Python 3.12 和 Harbor 0.27.0。执行设备需要可用的 Docker，以及 Harbor 0.27.0、`uv` 或 Python 3.12 及以上版本中的一项。常驻客户端启动时识别本机的 OpenCode、xiaoO 和 JiuwenSwarm，并读取各自配置中的模型。请先在执行设备上配置相应 Agent 的运行环境和模型凭据。

[自定义 Benchmark 与题集验证](../evaluation/develop-benchmark.md)

从已获得的 Harbor Task 目录生成只读评测集清单。SWE-bench Verified 可以使用 Harbor 下载后的本地题集目录，并用 `--hub swe-bench/swe-bench-verified` 登记来源并校验题号。将示例日期替换为发布该数据集版本的时间。

```sh
python3 extensions/evaluation/benchmarks/harbor/job.py manifest /path/tasks /path/harbor-store \
  --id swe-bench-verified --name 'SWE-bench Verified' --revision 1 \
  --created-at '2026-01-01T00:00:00Z' --hub swe-bench/swe-bench-verified > /path/benchmark.json
```

平台设置 `EVALUATION_BENCHMARK_MANIFEST`、`EVALUATION_BENCHMARK_SIGNING_KEY` 和 `EVALUATION_HARBOR_STORE`，然后由单个部署进程执行仓库的数据库升级流程。跨主机的实例共用外置事务库、ClickHouse、`EVALUATION_HARBOR_STORE` 中的冻结题集和平台产物存储，使用相同的签名密钥和题集配置。设备重连使用原来的设备身份和本机持久目录。可通过 `EVALUATION_HARBOR_PYTHON` 指定平台的 Python。

已有 Harbor Job 部署先更新执行设备的常驻客户端，再更新平台打包服务。平台的 `EVALUATION_HARBOR_TASK_MAX_EXTRACTED_MIB` 默认是 64，支持 1 至 256 的整数。该值限制单题包解包后的大小，包含派发元数据。单题另有 10,000 个归档条目上限。整 Job 压缩包最多 1 GiB，解包后最多 4 GiB。旧的 `dispatch-bundle`、`prepare-answer`、`answer-bundle` 和 `receive-bundle` 已退役，实验入口统一使用 Harbor Job。

## 自动导入评测集

启用评测集存储和 Benchmark 签名配置后，平台默认导入 SWE-bench Verified。如需配置其他评测集，将仓库中的 [五个评测集示例](../../../../deploy/config-examples/benchmark-datasets.example.yaml) 复制为部署目录下的 `config/benchmark-datasets.yaml`。源码和镜像启动脚本都会读取这份清单，启动和升级时保留用户文件。镜像启动脚本将部署目录下的 `config` 只读挂载给 API，容器读取 `/config/benchmark-datasets.yaml`。

平台优先读取 `EVALUATION_HARBOR_IMPORTS` 显式指定的清单，然后查找部署目录的默认清单。两处均未配置时使用内置清单。源码启动时，显式相对路径以部署目录为准。镜像启动时，显式路径应指向容器内可读的文件。清单无法读取或解析时，启动失败并报告路径和原因。自定义清单覆盖内置清单，示例已包含 SWE-bench Verified。手工 Benchmark 清单可并存，同一题集 ID 由手工清单优先使用。

配置的顶层是评测集条目列表，支持 JSON、`.yaml` 和 `.yml`。每个条目使用稳定的 `id`，指定 `hub` 或 `source`。`autoImport: true` 随服务启动导入，`false` 在用户第一次从实验向导选中时导入。可选的 `description` 最多 200 个字符，填写后在评测集卡片展示介绍，卡片显示前 120 个字符。修改介绍后重启 API 生效，已发布版本继续复用。单个条目格式有误时，服务报告其序号并继续处理其余条目。

本地 `source` 的相对路径以清单文件所在目录为准，`~` 和 `~/…` 指向 API 进程用户的主目录。使用默认清单时，可将本地 Task 目录放在 `config` 下，以便两种部署读取同一个相对路径。配置其他位置时，镜像部署需提供对应挂载。若已发布题集因共享存储缺少快照变为不可用，恢复原版本的快照目录即可。

容器部署内置 Harbor CLI。源码部署优先使用 `EVALUATION_HARBOR_CLI` 指定的程序或 PATH 上支持导出的 Harbor。缺失时使用 uv 或 Python 3.12 在 Harbor 存储目录准备并缓存平台 CLI。本地目录导入只需要平台 Python。

平台启动后在后台导入。实例共用导入租约、下次重试时间和发布清单。下载并校验成功后，题集出现在现有评测集列表。相同来源和 ID 在重启后复用已冻结的版本，旧版共享目录中已有的清单校验后也会登记入库。变更来源时配置新 ID。手工清单可以和自动导入条目同时使用，ID 需要独立。

导入中的状态在实验向导的题集选择器查看。发布后可在「评测数据集」按 Benchmark 筛选。官方评估器按题集命名，出现在「评估器」的「预置评估器」中，并在实验向导选择该题集时自动绑定。

通过 `source` 导入本地 SWE-bench Verified 子集时，设置 `benchmarkKey: "swe-bench/swe-bench-verified"`。平台校验题号后启用镜像和评分依赖故障识别。没有来源标记的本地题集如果与官方 500 个题号完全一致，平台会在下次派题时自动识别，已有题集无需重新导入。题号可以使用原始格式，也可以带 `swe-bench/` 前缀。

Hub 导出包或 `source` 目录根部有 `dataset.toml` 时，导入器按 `[[tasks]]` 的顺序建立 Case。每项用 `组织/题名` 和 `sha256` 摘要固定题包，导出的题包须位于根部以题名命名的直属目录下。缺题、题名冲突或摘要不符时，导入失败。没有 `dataset.toml` 的目录按现有 Task 布局导入。

清单和 `[[files]]` 声明的文件随题集冻结。带 `metric.py` 的题集通过各题的 Verifier 逐题评分，报告使用平台现有汇总规则。每题仍需有根目录 `instruction.md`，并满足逐题派发和评分的其他要求。

## 准备执行设备

执行客户端启动时检查 Docker 和 Harbor，运行中随设备心跳约每 60 秒复查。客户端按顺序检查 `AGENT_INSIGHT_BENCHMARK_RUNTIME` 指定的虚拟环境、自己的缓存、旧版缓存以及 `PATH` 中兼容的 Harbor 0.27.0。执行客户端安装时可以通过该变量复用本机已有虚拟环境，值为包含 `bin/harbor` 的环境目录。探测结果变化时，客户端在原连接上更新执行能力。点击环境检查时，执行设备验证所选 Agent 和模型，并在需要时使用 `uv` 或 Python 创建独立运行时，后续 Job 复用该运行时。首次准备时执行设备需要访问对应的软件源。可通过 `DEVICE_HARBOR_PYTHON` 指定 Python。

部署新版时应用事务库迁移，并更新需要运行新实验的常驻客户端。支持环境检查的客户端重新连接后会登记该能力，实验向导据此判断能否发起检查。

同一台执行设备可以同时处理多项环境检查和多个 Harbor 实验。实验里的并行数控制本次实验内同时运行的用例数量。向导会区分等待执行机接单和正在检查。先更新平台实例，再更新常驻客户端，使客户端可以验证平台返回的 OTLP Trace 接收回执。新客户端连接旧平台时沿用串行派单。

常驻客户端安装包内含对应版本的执行脚本。使用自定义脚本时，可以通过 `DEVICE_HARBOR_JOB_SCRIPT` 指向同版本的 `job.py`。非默认模型端点可按 Harbor 运行环境配置 `HARBOR_MODEL_API_KEY_NAME` 和 `HARBOR_MODEL_BASE_URL`，执行设备同时提供实际的模型环境变量。

常驻客户端使用登记时取得的采集 Key。直接运行客户端程序时，可通过 `DEVICE_HARBOR_CAPTURE_KEY` 提供同项目的采集 Key。设备通过现有 OTLP Trace 入口上报，并把 Trace ID 关联到对应的 Case Run。自动创建的 Harbor 环境包含 OpenCode 的 ATIF 转换依赖 `harbor-atif2otel==0.1.1`。客户端在复用已有环境前会验证 ATIF 转换和 OTLP 编码依赖。环境缺少依赖时，客户端在环境准备阶段尝试使用兼容环境或新建独立运行时。JiuwenSwarm 企业版沿用 Worker 的遥测配置，平台按会话和请求编号关联已有 Trace。企业版 Harbor 会话的目录提示使用答题容器的默认工作目录。升级此集成时，执行端、企业工具桥和 Rail 需使用同一版本。

JiuwenSwarm 个人版使用设备上已配置的模型。客户端先尝试将设备上的 Python 虚拟环境只读挂载到题目容器。如果虚拟环境的 Python 软链接在容器内失效，客户端会尝试用镜像中主、次版本相同的 Python 加载设备上的依赖，并验证 JiuwenSwarm 版本、命令行入口和 NumPy。验证通过后，同一任务镜像的用例复用这套挂载。

无法复用时，客户端通过 Docker 自动准备与已安装九问版本匹配的运行时并缓存，同一架构和版本的后续运行复用缓存。首次构建需要设备能拉取 Docker Hub、GHCR 镜像并下载 Python 和软件包。无需单独安装宿主机 uv 或 Docker Buildx。

平台和客户端更新后，新 Job 的 Trace 可在客户端后台补传。临时上传失败时，队列在设备本地保留，客户端重启后继续，最长重试七天。官方评测先完成，链路补回后自动重试因缺少链路证据而未计分的追加评估项。部署时先更新平台，再更新常驻客户端。

OpenCode 的 Harbor Trace 在「任务内容」优先显示根 Span 中的题目指令，缺少时读取最早的模型用户输入。两处都缺少输入时显示 `OTel Session`。「Agent」显示实际使用的 Agent，例如 `build` 或 `plan`。若已有 Trace 的任务内容显示为 `opencode`，可在更新服务端后运行部署流程中的观测迁移，使用已上报的 Span 重建摘要。

升级后的执行客户端在 OpenCode 和 xiaoO 的上报中声明实际框架。链路树从已采集的任务指令或模型输入显示一条 USER 节点。平台能从旧报文保留的字段恢复节点类型、工具详情和 Token，已有 Case 链接可以继续打开对应 Trace。部署后可运行 `npm run observation:migrate`，为已索引的 Harbor Trace 重建 Token 摘要。JiuwenSwarm 个人版在主 Agent 下显示同一执行主体的调用和迭代，步骤和推理过程保留在时间线中。

常驻客户端自带 SWE-bench Verified 的 SWR 基础镜像仓、GitCode Raw 规则和公共 PyPI 下载源。评分器优先从 GitCode 读取依赖文件，失败时限时回源。可通过 `DEVICE_HARBOR_MIRRORS` JSON 文件覆盖规则，在 `common` 中设置 `pypiIndexUrl`、`uvReleaseBaseUrl` 和 `pythonInstallMirror`，在 `datasets` 中按 Hub 名称设置 `dockerImageRepositories` 或 `githubRawTemplate`。`null` 关闭指定公共默认值，空数组关闭题集基础镜像仓，空字符串关闭题集 Raw 镜像。已有 `harbor-verifier.json` 的 Python 包源继续优先用于评分。

在 Harbor 实验向导的「待执行 Agent」中，选择执行客户端上报的具名 OpenCode Agent，例如 `build` 或 `plan`。已保存默认 OpenCode 入口的旧实验可沿用原配置重跑。选中具体 OpenCode v2 Agent 时，客户端从 OpenCode 读取模型、命令、Skills、插件、MCP 和权限，在题目沙箱挂载该 Agent 的配置和匹配版本的运行时。xiaoO 使用本机密钥文件或当前选中配置引用的密钥变量，准备检查和实际运行读取相同来源。Harbor 在沙箱中用逐题采集 Hook 替换本机的 Insight 上报 Hook，Trace 由常驻客户端统一回传并关联 Case。

OpenCode 的提供商目录为空时，客户端仍可按已配置的内置提供商标识从本机凭据库导出模型 Key，供 Harbor 沙箱完成认证。普通实验由本机 OpenCode 直接读取本机凭据库。

JiuwenSwarm 个人版默认连接本机 `ws://127.0.0.1:19000/ws`，可用 `AGENT_INSIGHT_JIUWEN_WS_URL` 指定其他地址。在 Linux 上，客户端通过监听端口识别 `jiuwenswarm-personal-gateway.service`，从正在运行的 Gateway 定位 venv 和数据目录。执行账号需要能读取 Gateway 的进程信息。容器部署可通过 `AGENT_INSIGHT_JIUWEN_CONTAINER` 显式指定，也可以沿用本机端口匹配。已有通过 `PATH` 安装的个人版仍可使用。

JiuwenSwarm 企业版使用所选 Agent 的已登记企业账号检查和准备工具中继。只有兼容的中继已就绪，客户端才通过准备检查。如果需要企业宿主机管理员操作，通过现有认证下载入口 `/v1/platform/install-assets/jiuwen-enterprise-admin` 获取管理包。在企业部署机解压后，以有管理权限的账号执行 `python3 install-jiuwen-enterprise.py <企业部署目录> --agent-id <所选 Agent ID>`。

在实验向导中选择一题或多题后启动。执行设备领取一个 Job，通过 WebSocket 回报进度。每道题完成后，设备独立通过 HTTP 上传 Trial 产物，再通过 WebSocket 提交产物引用。同一常驻客户端在所有 Job 间共享 4 个 Trial 回传名额。某题临时上传失败时单独重试，其他已完成题继续回传和评分。旧 Case 被拒绝的结果保存在设备工作目录旁、以 `.rejected-trials` 结尾的私有目录中，可按运维保留策略清理。从 HTTP 回调迁移到 WebSocket 回报时，先更新平台实例。客户端每次连接时协商派单能力，连接旧平台时回退到串行领取。平台继续接收现有 HTTP 结果回调。

客户端接单后，Case 显示「等待执行」。单题启动后，报告和单题详情显示「作答与评分中」，直到客户端开始上传结果。如果作答中断但评估器仍产出了可核验的分数，Case 保留该分数，并在详情中说明作答异常。有效的 0 分计入均分。

平台连接切换时，同一设备可在租约内继续原 Job。如果执行租约提前到期，平台保留已收到的 Trial 结果，并将未完成的题在原设备上排队恢复一次。恢复仍使用原实验和 Job ID，每道补跑题使用新的 Case Run。超时、取消和恢复后再次中断的题可从现有报告查看。

## 导入历史实验

先准备旧 PostgreSQL 或兼容的 openGauss 一致性备份、旧制品目录和冻结题集目录。将冻结题集放在新版 `EVALUATION_HARBOR_STORE/datasets`，保留目录名和文件内容。使用 `LEGACY_HARBOR_DATABASE_URL` 和 `LEGACY_HARBOR_ARTIFACT_DIRECTORY` 指向旧库和制品备份。账号映射 JSON 为数组，每项包含 `legacyWorkspace`、`legacyOwner`、`projectId`、`workspaceId` 和 `principalId`。如果设备身份发生变化，可附加 `clients` 对象，键值分别为旧、新客户端 ID。

```sh
node --import tsx tools/migrate-harbor-history.ts /path/owner-map.json
node --import tsx tools/migrate-harbor-history.ts /path/owner-map.json --apply
```

先用第一条命令核对实验、Case 数、缺少快照的题数和 `missingEvaluators`。第二条命令使用新版数据库和制品配置写入，保留原 `bexp_` 链接、当前 Case 的官方和追加评分、原始指标、人工修正、评论与制品。仅当题目快照通过校验且自定义评估器定义齐全时，才能按同一配置重跑。旧备份若只保存了 Skill 哈希，预览会报告缺少对应评估器定义。已导入的实验可以用同一份备份再次执行 `--apply`，补齐可用定义并保留新版已写入的反馈。未映射的历史评论作者以旧账号标识显示。

在向导最后一步可选择无需参考答案的内置评估器或已发布的自定义 LLM 评估器。创建实验时冻结自定义配置、版本和关联的 Skill 内容。设备需要配置 Trace 上报。平台等待对应 Case Run 的 Trace 索引完成，最多等待两分钟，然后为所选版本读取同一个冻结快照。报告中官方分数一栏和追加评估器结果各自更新。

运行 `node --import tsx --test test/ST/evaluation/harbor-job.test.mjs test/ST/evaluation/harbor-recovery.test.mjs` 验证逐题回执、WebSocket 心跳续租和跨进程接管。接管测试默认使用临时 SQLite。也可通过 `HARBOR_TEST_POSTGRESQL_URL` 或 `HARBOR_TEST_OPENGAUSS_URL` 指定对应引擎的专用空库，该测试会执行事务库迁移。

## 可靠性实验

在「实验」中新建 Harbor Benchmark 实验，选好数据集、题目、设备、Agent 和模型后启用「可靠性评测」，再选择要运行的扰动小类。每道题生成重复的无扰动基线，以及所选小类的扰动运行。并行数控制同一实验内同时执行的试次。题包没有声明 Agent 时限时，使用向导填写的作答时限。

执行设备需要 Docker、Harbor 0.27.0 和所选 Agent 的可用运行环境。使用与平台配套的常驻客户端。可靠性环境检查会核验客户端的可靠性协议和扰动目录版本，并检查框架适配器。支持具体的 OpenCode v2 Agent、xiaoO、JiuwenSwarm 个人版和带可靠性 Rail 的 JiuwenSwarm 企业版。设备更新后重新执行环境检查。

在报告的 Case 明细按扰动大类或小类筛选运行。在鲁棒性页可查看每个小类的基准及扰动答对数、可比较题数和表现保留率。可比较题同时具备有效的二元基线和有模型反馈证据的有效扰动结果。只有明确对错判定的评分进入答对率和答案一致性。工具使用一致性、操作顺序一致性和用时一致性按各自可用的工具记录或作答用时计算。仅含其他数值指标的评分保留在 Case 中，显示为「不可比较」。有无效步骤评分的 Trial 的评分不进入统计。在 Case 详情打开可靠性证据，检查扰动是否触发、模型是否收到反馈以及 Hook 检查的原始诊断。
