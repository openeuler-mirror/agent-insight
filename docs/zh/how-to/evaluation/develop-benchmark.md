# 开发自定义 Benchmark

[文档中心](../../../README.md) · [English](../../../en/how-to/evaluation/develop-benchmark.md)

如果任务可以用容器提供环境、用校验脚本产出奖励，沿用 Harbor，在题集里增加 Task 即可。需要不同的任务协议、执行器或结果格式时，再评估新增适配器。

## 从一道题生成可重复的清单

在仓库根目录用 Python 3.11+ 运行。示例在临时目录建题集，要求 Agent 把 42 和 61 的和写入文件。校验器通过文件检查结果。此步只生成清单，尚未启动容器或调用模型。

```sh
set -eu
work=$(mktemp -d)
task="$work/tasks/order-total"
mkdir -p "$task/environment" "$task/tests"
cat > "$task/task.toml" <<'TOML'
version = "1.0"
[agent]
timeout_sec = 120.0
[verifier]
timeout_sec = 30.0
TOML
echo 'Write the sum of 42 and 61 as a single integer to /app/answer.txt.' > "$task/instruction.md"
printf '%s\n' 'FROM debian:bookworm-slim' 'WORKDIR /app' > "$task/environment/Dockerfile"
cat > "$task/tests/test.sh" <<'SH'
#!/bin/sh
set -eu
mkdir -p /logs/verifier
score=0
if [ -f /app/answer.txt ] && [ "$(cat /app/answer.txt)" = 103 ]; then score=1; fi
echo "$score" > /logs/verifier/reward.txt
SH
chmod +x "$task/tests/test.sh"
build_manifest() {
  python3 extensions/evaluation/benchmarks/harbor/job.py manifest "$work/tasks" "$work/store" \
    --id orders --name Orders --revision "$1" --created-at 2026-12-13T00:00:00Z
}
build_manifest 1 > "$work/manifest.json"
build_manifest 1 > "$work/repeat.json"
cmp "$work/manifest.json" "$work/repeat.json"
python3 - "$work/manifest.json" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    data = json.load(f)
assert data["adapterKey"] == data["evaluatorKey"] == "harbor"
assert data["requiredArtifacts"] == ["harbor-trial.json"]
case, = data["cases"]
payload = case["evaluationPayload"]
assert case["externalCaseId"] == payload["taskId"] == "order-total"
print(payload["taskId"], payload["datasetVersion"], payload["publicHash"])
PY
echo "$work"
```

- `instruction.md` 定义用户目标，`environment/Dockerfile` 定义运行环境，`tests/test.sh` 在校验阶段写 `/logs/verifier/reward.txt`。用例检查文件内容，Agent 只回复“已完成”不能得分。
- [导入器](../../../../extensions/evaluation/benchmarks/harbor/benchmark.py)保存冻结副本。把存储目录放在输入目录之外，使用唯一的任务目录名和普通文件。避免符号链接。`datasetVersion` 标识题集快照，`publicHash` 对应单题内容，`revision` 是显式发布的版本。
- 在同一个 shell 中修改 `instruction.md`，执行 `build_manifest 2 > "$work/next.json"`。比较两份清单的 `evaluationPayload`，题目 ID 应保持不变，两项摘要应变化。只改发布编号不会改变题目内容。发布前保留原快照，避免旧实验找不到题目。

## 让平台执行

按[Harbor 部署指南](../platform/harbor-benchmark.md)配置 `EVALUATION_BENCHMARK_MANIFEST` 指向清单，`EVALUATION_HARBOR_STORE` 指向同一次导入的 store。多个 API 实例共用冻结题集、签名密钥和产物存储。示例的临时目录需换成持久路径。不要把自编题目标为官方题集。

1. 在页面核对题集和 `order-total`，选择有 Docker、Agent 和模型的设备。先跑单题单并发。检查设备接单、环境准备、作答、校验和上传各阶段。
2. 核对 Trial 对应的题目、设备、执行 Trace 和 `harbor-trial.json`。分别用正确答案、错误答案和缺文件验证奖励应为 1、0、0。容器构建失败或结果文件无效要单列执行错误。
3. 模拟一次重连，确认重发不会产生第二份计分，其他任务不能引用本次产物。可靠性对照实验还需核对基线和故障组合。

## 需要另一种执行协议时

[扩展清单](../../../../extensions/evaluation/benchmarks/registry.json)列出 Harbor。当前[服务组装](../../../../apps/server/src/bootstrap/http.ts)显式构造 Harbor 实现，添加 JSON 条目不能自动获得新的执行能力。先对齐 [Benchmark 服务](../../../../packages/core/evaluation/interfaces/benchmark-service.ts)和 [Harbor 适配契约](../../../../packages/core/evaluation/interfaces/harbor-benchmark.ts)，再分别实现题目导入、版本冻结、执行计划、设备能力、结果验证和报告。沿用 WebSocket 下发与统一 HTTP 产物上传。

在已安装 Harbor 0.27.0 及测试依赖的 Python 环境运行。检查跳过项，确认实际覆盖的运行器。

```sh
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p '*_test.py'
```
