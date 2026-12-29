# Harbor 集成扩展方案：自定义数据集、预置与自定义评估器

## 1. 背景与改造目标

用户在平台上创建了一道题，想用客户端已有的 OpenCode v2 作答，再用几种方法给同一份回答打分。如何接入 Harbor，又让用户继续使用现有的评测集和实验向导？

> **示例**　单价 37 元，买 3 件，整单减 8 元。应付多少？只返回整数。
>
> **参考答案**　`103`　　**假设 Agent 回答**　`应付 103 元`

这份回答算对了金额，却多写了文字。预置的「完全匹配」给 0 分。自定义评估器可以把金额和格式分开打分，让用户看出分丢在哪里。

**目标是一次作答，多项评分。** 用户只需发布数据集、选择 Agent 和评估器。平台负责生成 Harbor 任务，保存回答和评分依据，并支持单独重评某一项。

## 2. Harbor 原生能力与扩展思路

Harbor 把一次任务执行称为 **Trial**。任务提供题面，环境提供运行空间，Agent 负责作答，Verifier 负责判分。平台把这四个角色分配到两个 Trial。

```mermaid
flowchart TB
    Q["平台中的一条用例"] --> S["客户端 · 作答 Trial"]
    S --> A["保存回答、产物清单和作答记录"]
    A --> G["服务端 · 评分 Trial"]
    G --> P["预置评估器"]
    G --> C["自定义评估器"]
    P --> R["同一条用例下分别展示得分与依据"]
    C --> R
```

- **作答 Trial** 使用客户端的 `NativeEnvironment` 和已发现的 Agent，关闭 Verifier。Linux、macOS 客户端需要 Harbor，普通实验本机作答无需 Docker。
- **评分 Trial** 在服务端用 Docker 启动独立的 Verifier 容器。同一道题本轮待评的各项共用一个评分 Trial，分别返回结果。

本文以普通实验为主。指定 Skill 版本作答时也复用这套机制。要比较不同版本，可分别运行同一评测集，在实验列表选择[实验对比](dataset-parity.md#实验对比与-skill-验证)。Harbor Benchmark 保留题包自带的官方评分，平台选择的追加评估器走上述服务端评分流程。详见 [Benchmark 追加评估器](harbor-job.md#追加评估器)。

## 3. 整体架构与执行流程

下图按时间展示一条用例。后文伪代码省略了超时、重试和部分参数，源码链接指向对应实现。

```mermaid
sequenceDiagram
    participant P as 平台服务端
    participant D as 设备客户端
    participant A as 本机 Agent
    participant V as 评分容器
    P->>P: 固定数据集和评估器版本
    P->>D: 下发题面、Agent、模型和执行要求
    D->>A: 通过作答 Trial 启动 Agent
    A-->>D: 返回“应付 103 元”
    D-->>P: answer_saved，回答已在设备落盘
    D-->>P: RESULT，提交回答和源 Trial 回执
    P->>P: 核验回执，按需读取作答 Trace
    P->>V: 提交同一题的待评项和评分输入
    V-->>P: 返回各项分数、依据和 Harbor 奖励
    P->>P: 核验并保存，更新实验报告
```

普通实验收到 `answer_saved` 后就可以派下一题。只有完整的 `RESULT` 通过校验后，当前题才进入评分。即使作答并发为 1，第二题也可能先出分。

源码：[逐题编排 evaluateExperimentCase](../../packages/core/evaluation/application/experiments.ts) · [设备回执校验](../../packages/core/evaluation/adapters/device-execution.ts) · [同题评分 scoreCaseItems](../../packages/core/evaluation/application/sandbox-scoring.ts)

## 4. 自定义数据集适配

用户在平台保存题面和参考答案。创建实验时固定数据集版本和所选用例，执行时按用途拆开字段。

```python
# 平台保存的用例
row = {
    "id": "price-01",
    "input": "单价 37 元，买 3 件，整单减 8 元。应付多少？只返回整数。",
    "expectedOutput": "103"
}

# 客户端作答只需要题面和执行配置
answer = executeCase(caseId=row["id"], prompt=row["input"], agent="build")

# 服务端将实际回答与参考答案交给评估器
gradingInput = {
    "caseId": row["id"],
    "taskInput": row["input"],
    "datasetInput": row["input"],
    "output": answer.text,           # 应付 103 元
    "reference": row["expectedOutput"]
}
```

客户端把题面写入临时任务的 `instruction.md`，在 `task.toml` 声明回答文件 `/tmp/answer.txt`。用户无需手写 Harbor 题包。多轮用例下发每轮的编号和输入，预期答案留在评分侧。选择已有 Trace 评分时，平台直接复用已保存的回答和证据，跳过设备作答。

源码：[数据集到实验用例的映射](../../packages/core/evaluation/application/experiments.ts) · [临时任务生成](../../extensions/evaluation/benchmarks/harbor/native_trial.py)

## 5. 客户端宿主机环境与 Agent 适配

以设备上已发现的 OpenCode v2 为例。客户端选择可执行文件，通过 `runNativeTrial` 启动 Python。下面这段配置决定了 Harbor 把哪个 Agent 和哪个环境配在一起。

```python
# native_trial.py 中的核心配置，省略会话参数和任务路径
config = TrialConfig(
    agent={"import_path": "opencode_v2:OpenCodeMounted"},
    environment={"import_path": "insight_native:NativeEnvironment"},
    verifier={"disable": True}
)
trial = await Trial.create(config)
await trial.run()
```

Harbor 根据配置创建环境和 Agent 适配器，再把**同一个环境对象**传给 `setup` 和 `run`。

```python
# Trial.create(config) 和 trial.run() 内部关系的简化示意
env = NativeEnvironment(client_fd=3)
agent = OpenCodeMounted(native_agent="build", device_session=session_id)

await env.start(force_build=False)
try:
    await agent.setup(env)                   # 探测版本，确认是 OpenCode v2
    await agent.run(instruction, env, ctx)   # 发起作答，保存回答文件
    await env.download_file("/tmp/answer.txt", artifact_path)
finally:
    await env.stop(delete=True)
```

**谁真正启动 OpenCode？** Python 适配器通过 `env.exec` 传递结构化请求。Node.js 客户端校验工作目录和请求顺序后，调用已发现的程序。普通实验不会在每道题开始时重新安装 Agent。

```text
# 展开上面的 setup 和 run，示意通道中的请求
setup → {"operation": "probe", "args": ["--version"], "stdin": ""}
run   → {"operation": "run", "args": ["run", "--standalone", "--format", "json",
                                     "--session", session_id, "--agent", "build"],
         "stdin": instruction}
```

环境还负责用 `upload_dir` 注入被测 Skill，用 `upload_file` 写入回答。这里的 `/tmp/answer.txt` 映射到本题私有目录。文件传输有路径检查，Agent 进程仍使用宿主机当前用户权限，工作目录不提供操作系统级隔离。

源码：[环境接口](../../extensions/evaluation/benchmarks/harbor/insight_native.py) · [OpenCode 适配器](../../extensions/evaluation/benchmarks/harbor/opencode_v2.py) · [客户端请求处理](../../apps/client/src/capabilities/execution/harbor-native-trial.ts) · [本机 OpenCode 执行](../../apps/client/src/capabilities/execution/native-opencode-evaluation.ts)

## 6. 预置评估器适配

注册表用 `required` 声明评估器需要的证据。完全匹配需要实际回答和参考答案，答案质量要求有实际回答，轨迹质量则要求有作答 Trace。平台在启动评分容器前先检查轨迹是否可用。

```mermaid
flowchart TD
    A["逐项检查评分输入"] --> B{"必须读取作答轨迹？"}
    B -->|是| C{"已取得可读的 Trace 快照？"}
    C -->|否| D["该项未评分，说明缺少证据"]
    B -->|否| E["加入本题待评列表"]
    C -->|是| E
    E --> F["同一评分 Trial 内逐项执行"]
    F --> G["规则类，如完全匹配"]
    F --> H["模型类，如答案质量"]
    F --> I["自定义评估器，见第 7 节"]
```

服务端的 `scoreCaseItems` 将待评列表交给 `sandbox.grade`。Harbor 在评分 Trial 中调用 `CaseVerifier.verify()`，由容器内的 `verifier.mjs` 逐项判分。

```python
# 容器内处理预置项，两个评估器读取同一份回答
for ref in ["preset-text-exact-match", "preset-result-answer"]:
    evaluator = registry.get(key=ref, version="1.0.0")
    result = evaluator.evaluate(gradingInput)
    results.append(result)

# Harbor 用评估器在列表中的位置区分奖励，未评分项不写入奖励
rewards = {str(i): r.score for i, r in enumerate(results) if r.status == "scored"}
```

「答案质量」会提取回答中的陈述和题目要求，再结合相关性、完整性、连贯性计算得分。因此一个评估器可能出现多次模型调用。完全匹配则无需调用模型。

源码：[预置评估器注册表](../../extensions/evaluation/evaluators/registry.json) · [完全匹配](../../extensions/evaluation/evaluators/exact-match/index.ts) · [答案质量](../../extensions/evaluation/evaluators/result-judges/answer-quality-evaluator.ts)

## 7. 自定义评估器与 Skill 适配

创建实验时固定评估器版本及其关联的 Skill 快照。评分容器中的 OpenCode 使用这份配置独立判分。客户端选用的被测 Agent 可以是 OpenCode、xiaoO 或九问。

```text
示例评估器「金额与格式」

题目 {{input}}
实际回答 {{output}}
参考答案 {{reference_output}}

金额正确得 80 分，整条回答只包含整数得 20 分。
分别说明两项得分依据，返回总分。
```

对于「应付 103 元」，按上述规则，**示例得分为 80 分**。若希望用脚本核对金额和格式，可以绑定包含 `scripts/check.py` 的评估 Skill。下图演示模型选择调用脚本时的流程。

```mermaid
sequenceDiagram
    participant J as 评分容器中的 OpenCode
    participant M as 平台转发的评分模型
    participant S as 受限脚本进程
    J->>M: 提交题面、回答、评分标准和可用工具
    M-->>J: 请求调用 run_skill
    J->>S: 执行 scripts/check.py，标准输入传入用例 JSON
    S-->>J: 返回金额正确、格式不符
    J->>M: 提交脚本结果
    M-->>J: 返回分数、判定和依据
```

绑定 Skill 后，模型可通过 `read_skill` 读取文件、通过 `run_skill` 执行脚本。**绑定只代表工具可用**，是否实际调用要看评估器 Trace。被测 Skill 影响 Agent 如何作答，评估 Skill 影响评估器如何判分。

源码：[提示词与结果解析](../../packages/core/evaluation/application/experiment-custom-evaluators.ts) · [工具定义](../../packages/core/evaluation/application/trajectory-custom-evaluators.ts) · [容器内判分](../../extensions/evaluation/evaluators/harbor-verifier.ts) · [Skill 执行边界](evaluator-skill-runner.md)

## 8. Trace 采集与评分结果回传

报告里有两类链路。看 Agent 如何作答，打开用例的 `traceId`。看某一项为什么得这个分，打开该项的 `evaluationTraceId`。同一份回答可以对应多条评估器链路。

```python
# 报告关系示意，省略存储字段
case = {
    "traceId": "作答链路",
    "output": "应付 103 元",
    "results": [
        {"name": "完全匹配",   "score": 0,  "evaluationTraceId": "规则评分链路"},
        {"name": "金额与格式", "score": 80, "evaluationTraceId": "自定义评分链路"}
    ]
}
```

服务端核对用例编号、评估器版本、分数范围和 Harbor 返回的奖励，校验通过后保存结果。规则评分记录执行区间，预置模型评分记录各阶段的输入输出和可用的 Token 统计，自定义评分记录实际的模型和工具调用。

**重评时会重新调用被测 Agent 吗？** 单项重评复用原回答，只运行选中的评估器。有源 Trial 归档时，服务端校验回答摘要后走 Harbor 的 `regrade`。历史记录缺少源 Trial 时，用空操作 Agent（`nop`）进入评分。两条路径都跳过重新作答。

若作答 Trace 迟到，文本评分可以先完成。平台后续补挂链路时保留已有得分。因缺少轨迹而未评分的项目，可在链路就绪后单独重评。

源码：[评分 Trial](../../extensions/evaluation/benchmarks/harbor/grading_trial.py) · [结果核验与回传](../../extensions/evaluation/benchmarks/harbor/grading.ts) · [评估器 Trace](../../packages/core/evaluation/adapters/evaluator-trace.ts) · [作答 Trace 补挂](../../packages/core/evaluation/application/experiment-trace-links.ts)
