"""失败集群：一个候选并入了相邻（相差 ≤2 步）且共享信号的步骤，cluster_size > 1。

并簇规则在 trajectory.py 的合并阶段；本插件只负责在并过簇的候选上补这个信号。
"""

SPEC = {
    "id": "cluster",
    "name": "失败集群",
    "kind": "post_merge",
}


def detect(cand, ctx):
    if cand.get("cluster_size", 0) > 1:
        yield "cluster"
