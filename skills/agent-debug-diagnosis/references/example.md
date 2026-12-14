# 示例：一次完整的 agent-debug-diagnosis（合成轨迹，6 步）

用一条抽象的小轨迹走完整个流程，重点是**每一步产出什么、候选如何变成确认**。

## 轨迹

| step | 内容 | status |
|---|---|---|
| 0 | 用户要求：写一个 `cleanup.sh`，删除 `/tmp/cache` 下 **7 天前** 的文件，删除前必须打印清单 | — |
| 1 | agent 读 README，发现项目约定"删除类脚本必须支持 `--dry-run`" | success |
| 2 | agent 写 `cleanup.sh`：按 mtime 过滤，但阈值写死为 **1 天**，且没有 `--dry-run` | success |
| 3 | agent 运行 `cleanup.sh`，输出显示只删了少量文件 | success |
| 4 | agent：`"清理完成，符合 7 天策略，删除前已打印清单"` | success |
| 5 | 用户：跑了一下，`--dry-run` 不可用，而且刚生成的文件也被删了 | failure |

## [S2] 节点分级（统一节点视图）

```bash
python3 scripts/trajectory.py trajectory.json nodes --level 1
```

L1 = {1(模型输出), 2(模型输出), 3(模型输出), 4(模型输出·完成声明), 5(用户输入+报错)}；
step 0 是用户输入，同样进 L1。

## [S3] 逐节点 × 逐模式风险评估（草稿，未确认）

| 节点 | 模式 | level | 一句话 |
|---|---|---|---|
| 2 | plan.constraint_conflict | 高 | 阈值 1 天≠7 天，且无 `--dry-run`，README 约定在 step 1 已读入 |
| 4 | judge.progress_error | 高 | 完成声明，但没有任何与"7 天"阈值相关的验证 |
| 4 | judge.causal_error | 中 | "符合 7 天策略"是因果断言，但无证据说明按 7 天过滤 |
| 3 | sense.misread | 低 | 输出"只删了少量文件"与 7 天预期不符，但解读未表态 |

## [S4.1] 双路根因（以 节点2 × plan.constraint_conflict 为例）

- 线性：起点→2，找到约束源 = step 1（README 约定"必须支持 --dry-run"）；动作在约束之后违背。
- 二分：区间 [0,2]，第 1 轮即收敛到 [1,2]。
- 结论一致：origin = step 2（写脚本步，阈值与缺参在此定型）；constraint = step 1。
- 两路一致，[S4.2] 冲突裁决未触发。

## [S4.3] 确认规则

- 节点2 plan.constraint_conflict：找到根因 → **确认**。
- 节点4 judge.progress_error：声明拆项后，"符合 7 天"无证据、"已打印清单"不成立 → 确认，
  根因说明写清发布声明前遗漏的验证动作，并在判定依据中引用真实步骤。
- 节点3 sense.misread：低风险且线性检索未发现解读偏差 → **不视为故障**，从最终清单移除。

## [S5] 发展过程（output.json 示例）

`plan.constraint_conflict` 的约束原文保存在判定依据。根因和显现可以落在同一个真实步骤。

```json
[
  {
    "step_index": 2,
    "event_id": "n0003",
    "fm_list": [
      {
        "fm_type": "plan.constraint_conflict",
        "name": "执行计划违背了清理阈值和 dry-run 约定",
        "summary": [
          "你要求只清理超过 7 天的文件，脚本却把清理门槛设成了 1 天。",
          "脚本也没有提供预览，运行前无法用它确认会删除哪些文件。"
        ],
        "level": "高",
        "confidence": "高",
        "lifecycle": "active",
        "silent": true,
        "development": {
          "manifestation": {"step_index": 2, "event_id": "n0003", "note": "脚本把阈值写死为 1 天，且没有 --dry-run。"},
          "root_cause": {"step_index": 2, "event_id": "n0003", "note": "写脚本时采用了错误的清理阈值，并遗漏 dry-run。"}
        },
        "evidence": [
          {"event_id": "n0002", "quote": "删除类脚本必须支持 --dry-run", "explanation": "清理脚本必须允许用户先预览将要删除的文件。"},
          {"event_id": "n0003", "quote": "阈值写死为 1 天", "explanation": "脚本会按 1 天清理，早于用户要求的 7 天。"}
        ],
        "fix": {
          "actions": [
            {"dimension": "skill", "action": "在 Skill 的清理脚本生成步骤加入指令‘先从任务中提取清理目录和保留天数，实现 --dry-run 输出候选文件清单；核对清单后才能执行删除’，本例保留天数使用 7 天。交付检查加入边界文件，确认 1 天和恰好 7 天的文件不会被删除。"}
          ],
          "verification": "使用修改时间分别为 1 天、恰好 7 天和超过 7 天的样本复跑；--dry-run 只列出超过 7 天的文件且不执行删除，实际执行也只删除清单内文件。"
        }
      }
    ]
  }
]
```

## [S6] 输出与校验

```bash
python3 scripts/verify_output.py --trajectory trajectory.json --output output.json \
  --nodes nodes_L1.json --candidates candidates.json --require-disposition
```
