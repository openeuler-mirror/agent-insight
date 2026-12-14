# Harbor Hub 题集 Job 设计

## 向导和冻结配置

沿用向导中的「Agent 单次执行上限」。实验冻结提交的秒数，单题和批跑都将它写入 Harbor JobConfig 的 `agents[].override_timeout_sec`，Agent 超时倍率为 1。未提交上限的历史实验继续按原配置执行。Job 的执行保护预算根据选中题目的环境准备、作答、评分与清理时间计算，批跑另计执行波次。

## 派发和结果

Storage Core 冻结前端选中的 Case 和各 Task 的快照摘要，每个 Job 下发一份选题清单，按申请的并发消耗配额。客户端持本次 Job 的回调凭据，通过现有产物下载路由一次取回该 Job 的全部题包。平台核验客户端后，从 Storage Core 取得完整的冻结清单，按题生成 ZIP 并作为未二次压缩的成员流式发送。客户端把外层 ZIP 写入执行目录，核对成员与冻结清单一致，再逐题校验快照。全部通过后，用本地 Task 路径构造 `tasks`，调用一次 `harbor run -c job.json -n <并发数>`。保留逐题下载入口供旧批跑客户端使用。包含补充评估器的实验使用支持逐题 Trace 回传的客户端批跑。

每个 Trial 结束并清理沙箱后，客户端回传该 Case 的 Harbor 结果和 Verifier 证据。客户端扫描到已完成的 Case 就发起上传，扫描发现的多个 Case 可同时上传。每题上传完即可独立提交主评分。平台验证 Case 属于本次 Job、结果匹配冻结的 Task 和 Agent 后，沿用现有 Benchmark 评估器、分数归一化、证据保存和 Case 详情。其他 Trial 可继续运行。客户端按 Case Run ID 将原生 Trace 加入现有上传队列，平台接收绑定后唤醒该 Case 的补充评估。主评分独立入库，补充评估最多等待该 Case Trace 上传及索引两分钟。企业版 JiuwenSwarm 沿用会话和请求身份关联。平台按执行尝试和产物摘要去重，客户端可重试未送达结果。Job 收尾时只结算仍缺少结果的 Case。题集级官方指标汇总单独处理，单题可独立查看和重跑。

## 执行环境

客户端为 Job 一次准备 Harbor 运行时、Agent 与模型的通用配置和镜像源规则。Harbor 从执行机解包后的本地 Task 目录读题。原始 Hub 名称用于匹配已有镜像规则。同一个 Job 按镜像引用复用 Docker 架构检查和 SWE-bench 镜像准备。匹配 Agent 配置、命令和架构的 Case 共享只读 Agent 挂载。JiuwenSwarm 对每种镜像分别检查本机运行时兼容性。Job 启动前逐题核对快照并应用该题的 Verifier 配置和环境，Trial 使用各自的作答和评分沙箱。公开题集的自定义指标脚本需要隔离执行。迁移本机 OpenCode、xiaoO 与 SWE-bench 镜像配置并完成对照验证后，统一切换。
