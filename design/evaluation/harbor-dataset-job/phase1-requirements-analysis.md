# Harbor Hub 题集 Job 需求

使用已导入的 Harbor Task 快照创建 Benchmark 实验时，按冻结的快照和选题启动一个 Harbor Job。用户继续在实验里查看 Case 进度、评分和证据。

- 向导填写的执行并发成为 Harbor 同时运行的 Trial 上限。
- 向导显示所选题目的 Agent 时限。用户直接启动时，各 Task 或步骤沿用原时限。用户显式输入新时限后，本实验内的 Agent 作答采用该值。
- 平台保存各 Case 的结果与题集级汇总，标明汇总对应的选题范围。兼容已有实验记录和本地 Task 题集。
- 完成、取消或重跑后，平台能够区分同一 Task 的不同 Trial 尝试。
