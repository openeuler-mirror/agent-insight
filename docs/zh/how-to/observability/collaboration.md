# 用 MCTS 查看跨会话协作

[文档中心](../../../README.md) · [English](../../../en/how-to/observability/collaboration.md)

同一 Trace 内的父子调用用 `parentSpanId`。如果撰写和复核分别运行在独立会话中，可以让两个会话各自保留 Trace，再用协作记录连接它们。

## 安装与启动

1. 在实际运行 MCTS 的 Linux 或 macOS 主机上进入「客户端安装」，选择 MCTS（xGovernor）。使用运行 MCTS 的账号执行命令，按提示提供仓库绝对路径。非交互安装可以先导出 `AGENT_INSIGHT_MCTS_REPO_DIR`。Windows 使用 WSL 时，安装和运行都在 WSL 完成。
2. [安装器](../../../../extensions/observation/agent-runtimes/mcts-xgovernor/install.cjs)把包装命令放在 `~/.local/bin/agent-insight-mcts-run`，配置默认放在 `~/.agent-insight/collectors/mcts-xgovernor-otlp/config.json`。检查实际路径和用户。不要把含凭据的配置发到工单。
3. 在原来可运行 MCTS 的目录，把 `~/.local/bin/agent-insight-mcts-run --strict -- ` 加到原命令之前，保留原参数。`--` 分隔采集器参数和业务命令。[启动器](../../../../extensions/observation/agent-runtimes/mcts-xgovernor/run.cjs)在严格模式下会暴露采集启动失败。默认允许在部分启动失败场景下继续运行业务，任务成功本身无法证明已采集。
4. 运行一次包含委托的任务。在「链路追踪」进入协作视图（`/observe/collaborations`），通过会话定位执行记录，核对方向和描述。从 Trace 详情也可按 Trace ID 查询关联关系。

## 对接其他分布式执行器

同一账号下发送两类 [OTLP Logs](../../reference/README.md)。例中 `writer` 和 `reviewer` 是协作内的会话名，`session-1` 和 `session-2` 对应采集到的实际会话。把数据写入日志记录的 `body.kvlistValue.values`，用 `eventName` 区分绑定与连线。下例测试 Web 请求解码之后的解析器输入，不能将外层 `framework/payload` 直接作为 HTTP 请求体。

```sh
node --import tsx - <<'JS'
const assert = require('node:assert/strict');
const { parseCollaborationLogs } = require('./packages/core/observation/application/collaboration-otlp.ts');
function record(type, fields) {
  const values = Object.entries(fields).map(([key, stringValue]) => ({key, value: {stringValue}}));
  return { framework: 'mcts-xgovernor', payload: {
    eventName: 'agent_insight.collaboration.' + type, body: { kvlistValue: {values} }
  }};
}
const collaborationId = 'orders-1';
const events = parseCollaborationLogs([
  record('session', { collaborationId, sessionId: 'writer', traceSessionId: 'session-1' }),
  record('session', { collaborationId, sessionId: 'reviewer', traceSessionId: 'session-2' }),
  record('event', { collaborationId, eventId: 'review-1', fromSessionId: 'writer',
    toSessionId: 'reviewer', description: 'Check the order total' })
]);
assert.deepEqual(events.map(e => e.kind), ['session','session','event']);
JS
```

- `collaborationId` 贯穿同一次协作。`sessionId` 用于连线，`traceSessionId` 用于查找执行会话。缺少一端时先核对这两组 ID 和账号归属。
- `eventId` 标识一次委托，重发时复用原值。方向由 `fromSessionId` 和 `toSessionId` 决定。不要把多次委托合并到同一个事件 ID。
- 识别到的协作记录缺少必填字段时会在应用前拒绝。比较两端绑定、事件及各自的 Trace 是否都到达。断网后恢复时检查积压是否送达且图上没有重复连线。

```sh
node --import tsx --test test/UT/core/observation/collaboration-otlp.test.ts test/UT/core/observation/collector-integration-mock.test.ts
```
