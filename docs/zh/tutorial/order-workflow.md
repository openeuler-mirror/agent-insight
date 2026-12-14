# 实战：一笔漏扣优惠的订单

[文档中心](../../README.md) · [English](../../en/tutorial/order-workflow.md)

单价 37 元，数量 3，整单优惠 8 元，正确实付为 `103`。准备[已接入的 OpenCode](README.md)、Python 3 和[平台分析模型](../how-to/platform/settings.md)。只在新的空白测试目录运行下面的命令。示例故意保留一处业务错误。

```sh
mkdir -p qa-order-check-1213/scripts
cat > qa-order-check-1213/SKILL.md <<'SKILL'
---
name: qa-order-check-1213
description: Calculate the total of an order with a fixed discount.
---
Run python3 scripts/total.py PRICE QUANTITY DISCOUNT from this Skill's directory.
Return the integer printed by the script, without any extra text.
SKILL
cat > qa-order-check-1213/scripts/total.py <<'PY'
import sys
price, quantity, discount = map(int, sys.argv[1:])
print(price * quantity)
PY
python3 qa-order-check-1213/scripts/total.py 37 3 8
```

## 01　观察

脚本先输出 `111`。在 Skill 工作台选择「新对话 → 上传已有 Skill」，选择整个 qa-order-check-1213 文件夹，确认包含说明和脚本。将同一目录放到测试项目的 `.opencode/skills/` 下，检查 `.opencode/skills/qa-order-check-1213/SKILL.md` 可读，用新会话执行下面的任务。

> 请使用 qa-order-check-1213 Skill 核算订单：单价37元，购买3件，整单减免8元。必须实际加载该 Skill 并按说明运行其 python3 脚本，只返回最终实付整数。

在链路追踪搜索 Skill 名。记录 Trace ID，核对 Skill 加载、脚本参数、工具输出和最后的回答。若 Agent 自行心算出 `103`，仍要检查脚本是否实际运行。

## 02　诊断

从详情进入[故障诊断](../how-to/diagnosis/diagnosis.md)。正常退出也可能少扣优惠。即使报告显示未确认故障，仍应把工具输出与 `37 × 3 − 8` 比较，保留证据。

## 03　修复

在 Skill Copilot 选择原版本，要求“修正 scripts/total.py，每单只扣一次固定优惠，保留三个参数”。检查修改为 `print(price * quantity - discount)`，下载草稿 ZIP。解压到独立目录，检查内容后再替换测试项目中的 Skill。不要同时保留两个同名副本。

## 04　复评

在已修复的 Skill 根目录运行 `python3 scripts/total.py 37 3 8`，预期 `103`。在 OpenCode **新会话**重复原提示，核对新 Trace ID。按[已有 Trace 评分](../how-to/evaluation/experiments.md)操作，预期输出填 `103`，两次使用同一个完全精确匹配评估器。下面是本地修复后实际完成的一次评测，只有一个用例。

![修复后的订单实验，实际输出和预期均为 103](../../images/report.png)

## 05　验证边界

补测 `37 3 0` 和 `37 1 8`，预期分别为 `111` 和 `29`。要在设备上比较两个正式版本，可用 [A/B 测试](../how-to/evaluation/skill-experiments.md)。手动复评不改变候选的发布状态。
