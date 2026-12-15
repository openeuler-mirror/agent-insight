# Walkthrough: the missing order discount

[Documentation](../../README.md) · [简体中文](../../zh/tutorial/order-workflow.md)

Three units at 37 each with an order discount of 8 should cost `103`. Prepare [OpenCode](README.md), Python 3 and a [platform model](../how-to/platform/settings.md). Use a fresh, empty test directory. The example deliberately contains a bug.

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

## 01 Observe

The script prints `111`. Choose **New conversation → Upload an existing Skill** and select the whole qa-order-check-1213 folder and check the files. Install the same folder in the test project under `.opencode/skills/`. Check that `.opencode/skills/qa-order-check-1213/SKILL.md` is readable. Use a fresh session.

> Load qa-order-check-1213 and actually run its Python script for 3 units priced at 37 with an order discount of 8. Return only the final integer.

Find the Skill name in Trace Analysis. Record the trace ID, Skill load, script arguments, tool output and final answer. The Agent might calculate `103` on its own, so inspect the tool call too.

## 02 Diagnose

Open [Fault diagnosis](../how-to/diagnosis/diagnosis.md) from the trace. A script can exit successfully and return the wrong amount. Even if no fault is confirmed, compare its output with `37 × 3 − 8`.

## 03 Fix

In Skill Copilot choose the original version. Ask for a fix to `scripts/total.py` that subtracts the discount once and retains all three parameters. Look for `print(price * quantity - discount)`. Download and inspect the draft ZIP in a separate directory. Replace the test copy. Avoid duplicate Skills with the same name.

## 04 Evaluate

Run `python3 scripts/total.py 37 3 8` from the fixed Skill root. Expect `103`. Repeat the prompt in a **new session** and record the new trace ID. [Score the recorded traces](../how-to/evaluation/experiments.md) using `103` and the same exact-match evaluator. Here is a completed single-case run after the fix.

![Expected and actual amounts both equal 103](../../images/report.en.png)

## 05 Check boundaries

Try `37 3 0` and `37 1 8`. Expect `111` and `29`. Use [A/B testing](../how-to/evaluation/skill-experiments.md) for two published versions. Manual scores do not change candidate release status.
