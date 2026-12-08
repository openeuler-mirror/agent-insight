# 部署 Harbor Benchmark

平台需要 Python 3.11 或更新版本。执行设备需要 Python 3.12、Harbor 0.27.0 和可用的 Docker。准备好模型凭据和对应 Agent 的运行环境后，在设备平台清单中登记 Agent 平台和可选模型。OpenCode、xiaoO 和 JiuwenSwarm 分别使用 `opencode`、`xiaoo` 和 `openjiuwen` 平台标识。

从已获得的 Harbor Task 目录生成只读评测集清单。SWE-bench Verified 可以使用 Harbor 下载后的本地题集目录，并用 `--hub swe-bench/swe-bench-verified` 登记来源并校验题号。将示例日期替换为发布该数据集版本的时间。

```sh
python3 extensions/evaluation/benchmarks/harbor/job.py manifest /path/tasks /path/harbor-store \
  --id swe-bench-verified --name 'SWE-bench Verified' --revision 1 \
  --created-at '2026-01-01T00:00:00Z' --hub swe-bench/swe-bench-verified > /path/benchmark.json
```

平台设置 `EVALUATION_BENCHMARK_MANIFEST`、`EVALUATION_BENCHMARK_SIGNING_KEY` 和 `EVALUATION_HARBOR_STORE`，然后由单个部署进程执行仓库的数据库升级流程。跨主机的实例共用外置事务库、ClickHouse、`EVALUATION_HARBOR_STORE` 中的冻结题集和平台产物存储，使用相同的签名密钥和题集配置。设备重连使用原来的设备身份和本机持久目录。可通过 `EVALUATION_HARBOR_PYTHON` 指定平台的 Python。

已有 Harbor Job 部署先更新执行设备的 Harbor 脚本，再更新平台打包服务。平台的 `EVALUATION_HARBOR_TASK_MAX_EXTRACTED_MIB` 默认是 64，支持 1 至 256 的整数。该值限制单题包解包后的大小，包含派发元数据。单题另有 10,000 个归档条目上限。整 Job 压缩包最多 1 GiB，解包后最多 4 GiB。旧的 `dispatch-bundle`、`prepare-answer`、`answer-bundle` 和 `receive-bundle` 已退役，实验入口统一使用 Harbor Job。

## 自动导入题集

在平台配置 `EVALUATION_HARBOR_IMPORTS` 指向以下 JSON 文件。启用 Hub 条目需要在平台安装 Harbor 0.27.0 或通过 `EVALUATION_HARBOR_CLI` 指定它的路径。每个条目使用一个稳定的 `id`，指定 `hub` 或 `source`，并设置 `autoImport: true`。本地 `source` 的相对路径以配置文件所在目录为准。

```json
[
  {
    "id": "swe-bench-verified",
    "name": "SWE-bench Verified",
    "hub": "swe-bench/swe-bench-verified",
    "autoImport": true
  }
]
```

平台启动后在后台导入。实例共用导入租约、下次重试时间和发布清单。下载并校验成功后，题集出现在现有评测集列表。相同来源和 ID 在重启后复用已冻结的版本，旧版共享目录中已有的清单校验后也会登记入库。变更来源时配置新 ID。手工清单可以和自动导入条目同时使用，ID 需要独立。

Hub 导出包或 `source` 目录根部有 `dataset.toml` 时，导入器按 `[[tasks]]` 的顺序建立 Case。每项用 `组织/题名` 和 `sha256` 摘要固定题包，导出的题包须位于根部以题名命名的直属目录下。缺题、题名冲突或摘要不符时，导入失败。没有 `dataset.toml` 的目录按现有 Task 布局导入。

清单和 `[[files]]` 声明的文件随题集冻结。带 `metric.py` 的题集通过各题的 Verifier 逐题评分，报告使用平台现有汇总规则。每题仍需有根目录 `instruction.md`，并满足逐题派发和评分的其他要求。

在已登记的设备上，通过 `DEVICE_HARBOR_CLI` 配置 Harbor 可执行文件的绝对路径，再运行 `apps/client/cli/execute-evaluations.ts`。可通过 `DEVICE_HARBOR_PYTHON` 指定设备的 Python。非默认模型端点可按 Harbor 运行环境配置 `HARBOR_MODEL_API_KEY_NAME` 和 `HARBOR_MODEL_BASE_URL`，执行设备同时提供实际的模型环境变量。

使用独立打包的设备程序时，将 `extensions/evaluation/benchmarks/harbor/` 部署到设备，并将 `DEVICE_HARBOR_JOB_SCRIPT` 指向该目录下的 `job.py`。

可通过 `DEVICE_HARBOR_CAPTURE_KEY` 提供同项目的采集 Key。设备通过现有 OTLP Trace 入口上报并把 Trace ID 关联到对应的 Case Run。OpenCode 的 ATIF 转换需要在设备 Python 环境中安装 `harbor-atif2otel==0.1.1`。

私有镜像通过设备上的 `DEVICE_HARBOR_MIRRORS` JSON 文件配置。在 `datasets` 中按 Hub 名称设置 `dockerImageRepositories` 或 `githubRawTemplate`。JiuwenSwarm 企业版另需预先配置企业账号与工具中继，使用 `INSIGHT_HARBOR_ENTERPRISE_AGENT` 指定执行端 Agent。

在实验向导中选择一题或多题后启动。执行设备领取一个 Job，通过 WebSocket 回报进度。每道题完成后，设备通过 HTTP 上传 Trial 产物，再通过 WebSocket 提交产物引用。平台可立即核验该题，报告逐题显示评分和产物。从 HTTP 结果回调迁移到 WebSocket 回报时，先更新平台实例，再启用设备的 WebSocket 逐题回报。平台继续接收现有 HTTP 结果回调。

平台连接切换时，同一设备可在租约内继续原 Job。如果执行租约提前到期，平台保留已收到的 Trial 结果，并将未完成的题在原设备上排队恢复一次。恢复仍使用原实验和 Job ID，每道补跑题使用新的 Case Run。超时、取消和恢复后再次中断的题可从现有报告查看。

在向导最后一步可选择无需参考答案的内置评估器或已发布的自定义 LLM 评估器。创建实验时冻结自定义配置、版本和关联的 Skill 内容。设备需要配置 Trace 上报。平台等待对应 Case Run 的 Trace 索引完成，最多等待两分钟，然后为所选版本读取同一个冻结快照。报告中官方分数一栏和追加评估器结果各自更新。

运行 `node --import tsx --test test/ST/harbor-job.test.mjs test/ST/harbor-recovery.test.mjs` 验证逐题回执、WebSocket 心跳续租和跨进程接管。接管测试默认使用临时 SQLite。也可通过 `HARBOR_TEST_POSTGRESQL_URL` 或 `HARBOR_TEST_OPENGAUSS_URL` 指定对应引擎的专用空库，该测试会执行事务库迁移。
