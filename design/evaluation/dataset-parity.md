# 评测数据集与逐轮执行

Web 通过项目下的评测集 REST 接口获取和编辑数据。详情页用 `view=items` 获取轨迹预览和历史版本号，保存草稿时使用同一版本的完整内容。目录可用 `includeGeneration=1` 查询正在生成和生成失败的评测集。已发布的生成集允许修改问答并发布新版本，原版本仍可供已创建的实验读取。

Core 将每个 Case 的首轮输入、末轮参考输出和完整轮次存入同一数据集版本。普通实验冻结数据集版本。设备命令 `evaluation.execute@5` 的多轮字段 仅下发轮次标识和输入，设备在一个 OpenCode 会话和一个总超时内顺序执行。服务端核对回执中的轮次顺序，评分使用归档 Trace 的末轮输出。多轮实验只派发给声明 `multiTurn` 能力的设备。

Core 将执行端的原始作答与评分一起提交，每个用例只在一条结果中保存 `actualOutput`。用例详情读取已保存的作答。已有的服务端实验若仅在内置完全精确匹配的回执中保存了原始文本，详情读取该回执的 `rawOutput`。已有设备实验可从归档 Trace 读取主执行的最终回答。

单项重评复用已完成用例的原始作答、固定参考答案和可用的执行 Trace。模型判分执行失败时，记录本次重评的失败原因，保留上一次已保存的评分、人工调分和判分 Trace。重评成功后，同一事务更新所选评分并清理该项的人工调分。已有 Trace 的用例按评估器追踪最新重试，重跑仅选择未评分或上次重试失败的项。重评其他项成功不能清除尚未解决的执行错误。生成 Trace 的用例重跑时才由固定实验计划再次调用 Agent。自定义模型评估器保存独立的评估 Trace，评分结果通过 `evaluationTraceId` 暴露已受理的 Trace 标识。

Skill 工作台的用例分析与普通实验共用历史 Trace 列表和用例关联组件。直接选择历史 Trace 时，评测集可选，按所选 Trace 版本和输出 Span 固定输入与回答。关联评测集时仅提交已绑定输出的用例，计数按有效关联计算。手工填写的预期答案优先于用例答案。未提供预期答案的用例只能使用无需参考答案的评估器。生成 Trace 时仍需选择评测集和执行用例。

Trace 数据集生成复用原有的逐轮输入归属、最终回答选择与去重规则，候选项可以来自同一个 Trace 的不同轮次。回流保留源任务、Trace 和版本。任务完成度评估按项目、工作区、用户、数据集、Case 和参考答案缓存提取的要点，缓存独立于已发布版本。

## 历史版本链接

旧链接 `/dataset/<legacyDatasetId>?version=<legacyVersionId>` 按当前项目和用户解析，跳转到已发布修订并保留 Case 定位。在新库中已有对应数据集版本的部署，可以用旧库归档的版本标识与新库核实后的修订建立映射。每个 JSON 数组条目包含 `legacyDatasetId`、`legacyVersionId`、`principalId`、`datasetId`、`revision` 和 `digest`，后两项取自目标版本的 REST 响应。使用服务端相同项目和数据库配置运行以下命令，第一条检查所属用户、修订和内容摘要，第二条登记映射。无映射的旧版本返回 404。

```sh
node --import tsx tools/map-dataset-versions.ts mapping.json
node --import tsx tools/map-dataset-versions.ts mapping.json --apply
```

## 跨版本验收样例

对照基线为 `upstream/master` 的 `9093049e8`。同一份 JSONL 包含一个两轮 Case，导入时两轮参考输出都是 `unpublished`。在草稿中把两轮参考输出分别改为 `Parcel K17 recorded.` 和 `K17`，发布为 v2 后读取 v1，原参考输出仍为 `unpublished`。

| 轮次 | 设备收到的输入 | 真实 OpenCode 会话中采集到的回答 |
| --- | --- | --- |
| remember | Remember parcel K17. | Parcel K17 recorded. |
| recall | Which parcel did I give you? | K17 |

新版的多实例实验系统用例使用实际设备客户端、真实数据库和本地受控模型端点。模型端点在第二轮检查会话中是否携带第一轮回答。用例核对两轮回执、末轮输出、评分和从该 Trace 生成的两条问答。原版单独运行其设备客户端、采集器和逐轮归一化逻辑，核对相同的回答和会话规则得分。
