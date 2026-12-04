# 专家 subagent 委托契约（[S3] 双专家 · [S4] 根因检索）

> 本文件定义**委托提示词**与**返回契约**。目标：委托与返回都极短，重内容全部走落盘文件。

## 铁律：重内容不走消息，走文件

| 内容 | 走法 |
|---|---|
| 输入（轨迹节点） | 主 agent 已落盘，委托只给**路径** |
| 输出（候选列表） | subagent 落盘，返回只给**路径 + 一行计数** |
| 模式定义 | subagent 自己 `python3 scripts/fault_modes.py show <id>` 取，委托里**不粘贴** |
| 判别方法 | 同上，`fault_modes.py show` |

委托提示词目标 **≤15 行**；返回目标 **≤5 行**。

## 一、[S3] 两位专家（外部类 / 内部类）

两位专家共用已有的 `nodes_L1.json`。独立运行缺视图时，主 agent 生成一次：

```bash
python3 scripts/trajectory.py trajectory.json nodes --level 1 --mode summary --out nodes_L1.json
```

### 委托模板（复制后替换尖括号内容）

```
你在做一条 agent 轨迹的故障**风险评估**，只评 <大类> 的模式，不要下确认结论。

输入（自己读，别问）：
- 节点视图：<绝对路径>/nodes_L1.json
- 原始轨迹：<绝对路径>/trajectory.json
- goal：在节点视图 trace.goal

任务：
1. python3 scripts/fault_modes.py brief --cat <external|internal> 看清本次可选模式。
2. 逐节点过信号（`sig:` 后的英文 id；error=true 即 status_or_error）。同一模式的定义、现象与定级判据只需 `python3 scripts/fault_modes.py show <fm_id>` 读取一次，按需展开具体步骤。
3. 产出候选：每条 = 节点 step_index + fm_id + level(高/中/低/初筛排除) + 一句话 note。
   直接信号=高，间接线索=中，具体而弱的线索=低。原文能直接否定该模式时，填初筛排除，并给 reason 和 1–5 条 exclusion_evidence（event_id、quote）。证据不足时不要直接排除。主 agent 合并时补齐 confirmed=false 和 excluded 处置。

落盘：把候选 JSON 数组写到 <绝对路径>/candidates_<external|internal>.json
格式：[{"step_index":N,"fm_id":"x.y","level":"高","note":"..."}]
返回：只回一行 `done <路径> 共 N 条` 加最多 3 条最值得注意的候选（fm_id@step）。不要贴完整清单。
```

### 返回契约（subagent → 主 agent）

```
done /abs/path/candidates_external.json 共 7 条
- judge.progress_error@72（完成声明无验证）
- sense.misread@45（失败读成成功）
- plan.req_omission@88（要求 5 条只做 3 条）
```

## 二、[S4] 根因检索（逐候选按需委托）

主 agent 只对高、中、低可疑候选按需委托。初筛排除项原样留存，跳过委托。判别方法由 subagent 自己从库里取。

```
确认候选的根因：轨迹 <traj>，候选节点 step=<N>，模式 <fm_id>。

1. python3 scripts/fault_modes.py show <fm_id> —— 按它的 `## 诊断`（method、manifestation、root_cause 及可选原因角色）执行，别自创方法。
2. 双路检索：线性遍历 + 二分≤3 轮（区间>12 步必须双路，≤12 步单路）。
3. 锚定同一因果链最早可核对的原因，按证据标注触发和近因。外部故障原始现象可核对而未定位根因时，origin_index 填 null。

落盘 <路径>/root_<fm_id>_<N>.json：
{"fm_id":"...","show_index":N,"confirmed":true,"origin_index":M,
 "development":{"manifestation":{"step_index":N,"event_id":"...","note":"..."},"root_cause":{"step_index":M,"event_id":"...","note":"..."}},
 "confidence":"高|中|低","evidence":[{"event_id":"...","quote":"逐字引文","explanation":"支持的判断"}]}
返回：一行 `done <路径> confirmed=<true|false> origin=<M>`。不要解释推理过程。
```

## 三、合并与失败处理

- 主 agent 读两个 candidates 文件，按步骤和模式去重。初筛排除与仍成立的线索冲突时保留为可疑，交 [S4] 裁决。
- **专家不可用/超时** → 主 agent 自己按 `fault_modes.py brief --cat X` 补完该类，不阻塞流程。
- 返回缺文件或格式不合法 → 让该 subagent 重写一次；仍失败则主 agent 接管。
- 两位专家的结论冲突（同节点同模式 level 差异）→ 以 expert 判据更具体者为高，note 里合并两条理由。

## 四、成本纪律（DO NOT）

- DO NOT 在委托里粘贴模式定义、节点正文、轨迹片段——给路径，让 subagent 自己取。
- 临时查询和输出留在当前诊断目录。用 `trajectory.py select` 展开所需步骤，无需在共享临时目录转储原始轨迹。
- DO NOT 让 subagent 返回完整清单——落盘 + 返回路径与计数。
- DO NOT 给 subagent 分配它不看库就能猜的活——判别方法一律 `fault_modes.py show`。
- DO NOT 让 subagent 写 output.json——那是主 agent 在 [S6] 的唯一职责。
