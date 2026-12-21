# 开发与验证 RAS 检测器

[文档中心](../../../README.md) · [English](../../../en/how-to/reliability/ras-detectors.md)

先按[设备指南](device.md)确认设备在线。下面沿 OpenCode 故障试验中的推理循环检测器，追踪一次配置如何生效。其他框架能接收配置，不代表也运行此检测器。

## 区分账号配置和设备覆盖

[账号配置契约](../../../../apps/server/rest-interfaces/foundation/device-management/ras-capabilities.openapi.json)提供 `/v1/platform/agent-ras/catalog` 和 `/v1/platform/agent-ras/config`。排查「客户端配置」页面时，应对照[设备配置契约](../../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json)和[页面请求](../../../../apps/web/src/lib/api/modules/foundation/device-management/client-ras-config.ts)。设备配置使用下面的路径，前缀均为 `/v1/platform/reliability`。

| 操作 | 方法和相对路径 | 核对内容 |
| --- | --- | --- |
| 查看可编辑字段 | `GET /config-schemas/{platform}` | 设备配置框架值为 `opencode`、`openjiuwen`、`xiaoo`。按字段类型、范围和选项校验 |
| 读取当前值 | `GET /clients/{clientId}/config?platform=opencode` | `effectiveConfig` 是生效值，`fieldSources` 标明内置默认值或设备覆盖，记录 `revision` 和 `delivery` |
| 保存覆盖 | `PUT` 到相同地址 | 传 `expectedRevision`、`overrideDiff`、`sync`。并发修改后先重读，比较差异后再保存 |
| 重新同步 | `POST /clients/{clientId}/config/sync?platform=opencode` | 可带 `configRef`，检查回执是否对应目标版本 |
| 恢复默认 | `DELETE` 到配置地址，追加 `expectedRevision` 查询参数 | 清除设备覆盖。重新读取来源和投递状态 |

## 按状态定位问题

- `saved` 只确认配置已保存。`sync_pending`、`sync_notified` 或 `pulling` 时，先查设备是否在线、是否连接同一平台、是否上报相应框架。
- `written` 后检查运行器加载。设备发送 `loaded` 回执后，平台对应状态为 `ras_loaded`。遇到 `notify_failed`、`load_failed`、`version_mismatch` 时，先保留错误码、设备 ID 和版本，分别检查通知、执行器和配置快照。
- [设备控制逻辑](../../../../apps/client/src/bootstrap/device-control.ts)使用 `ras.events` 回传事件。每批 1 到 32 条，事件数组序列化后不超过 128 KiB，返回的 ID 数量应与事件数相同。断线后检查持久队列重发。遇到 `DEVICE_RAS_OUTBOX_UNAVAILABLE` 时检查设备状态目录的持久化、权限和剩余空间，避免清空待发送记录。

## 从保存配置到实际生效

1. 在「客户端配置」中选中设备和框架。记录设备 ID、框架和配置版本。常驻客户端在现有 WebSocket 上接收 `ras.config`，无需另起轮询进程。
2. [配置接收器](../../../../apps/client/src/capabilities/ras/ras-config.ts)检查 `scope=client`、本机 `clientId`、有效期和 `schemaVersion=ras-config@1`。版本应为 `ras-config@1-<修订号>-<configRef>`。校验和基于 `JSON.stringify(config)` 的 SHA-256，改变序列化顺序也会影响校验。
3. 设备在配置目录写入 `<platform>.json` 和 `<platform>.receipt.json`。默认目录在设备状态目录的 `ras-config/` 下，可由 `DEVICE_RAS_CONFIG_DIRECTORY` 指定。排查时对照版本和校验和，避免手改文件或用另一台设备的回执覆盖。
4. `written` 表示配置已写入。OpenCode 试验将本次配置固定到运行目录，执行器的 `configLoad` 须与本次的设备、框架、引用、版本和校验和一致，才有 `loaded` 的依据。只看到写入回执时，先确认确实启动过对应执行器，再查回执是否发出。

## 用分块输入验证检测

从仓库根目录运行，无需模型或设备。两句时没有命中，下一块补齐第三句后命中。关闭总开关后，同一段内容不应命中。

```sh
node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { createThinkingLoopDetector } from './apps/client/src/capabilities/ras/opencode-thinking-loop.mjs';
const config = { enabled: true, detectors: { llm_thinking_loop: {
  enabled: true, detection_start_chars: 1, window_max_chars: 100,
  loop_repeat_threshold: 5, similar_clause_sim_threshold: 0.95
} } };
const scan = createThinkingLoopDetector(config);
const half = 'abcdefghij'.repeat(5);
assert.equal(scan(half), undefined);
assert.deepEqual(scan(half), { kind: 'llm_thinking_loop', level: 'L1',
  mode: 'suffix_cycle', count: 5, threshold: 5, period: 10, start: 0, end: 100 });
const steps = Array.from({ length: 5 }, (_, i) => 'Step ' + i + ': check order').join('\n');
const sample = steps.padEnd(100, ' ');
assert.deepEqual(createThinkingLoopDetector(config)(sample), { kind: 'llm_thinking_loop',
  level: 'L2', mode: 'similar_clauses', count: 5, threshold: 5, start: 0, end: 100 });
assert.equal(createThinkingLoopDetector({ ...config, enabled: false })(sample), undefined);
JS
```

示例参数用于测试。[检测器](../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs)要求两个开关为布尔值，开启后起检字符数为正整数，窗口至少 100 字符，有效窗口最多 65,536 字符，重复阈值至少 2，近似度在 0 到 1 之间。

[OpenCode 执行器](../../../../apps/client/src/capabilities/ras/opencode-reliability.mjs)消费 `session.reasoning.delta` 和 `session.text.delta`，按模型调用、助手消息、通道和片段序号隔离缓冲区。累计达到起检阈值并填满窗口后，每新增一个窗口扫描一次。L1（suffix_cycle）在窗口末尾最多 600 字内检查长度为 10 至 150 的连续重复周期，无需句末标点。L2（similar_clauses）过滤代码块并提取超过 5 个有效字符的子句，用 SequenceMatcher 相似度聚合相似子句，达到阈值时返回已确认的组内数量。两者使用相同的重复次数阈值。终端同一增量先查 L1，再查 L2，均未命中时才考虑 L3。场景编号不决定告警层级。

## 扩展与验收

- 新检测器先定义输入事件、分流键、阈值、受控内存上限和重置时机。复用配置校验和已有消息传递。新增字段时同步核对平台编辑器、配置快照和客户端读取逻辑。
- 将检测和动作分开记录。此例命中会请求中断，只有响应确认和对应会话的中断事件才能证明动作完成。检查 [试验证据](fault-trials.md)，不要将一次告警计为恢复成功。
- 在现有测试中覆盖流式分块、近似重复、合法长文本、跨会话隔离、禁用、过期配置及重放。以下命令分别覆盖检测、回执与事件处理。

```sh
node --import tsx --test test/UT/apps/client/opencode-thinking-loop.test.ts test/UT/apps/client/device-control.test.ts test/UT/core/foundation/device-management/ras-config-receipts.test.ts test/UT/core/observation/observation-ras-events.test.ts
```

## OpenCode 交互终端

在 Linux 或 macOS 安装页选择 OpenCode，复制标准命令，在运行 OpenCode 的同一用户环境执行。安装器根据本机二进制的主版本选择 v1 或 v2 插件。若机器上有多个版本，先用 DEVICE_OPENCODE_BINARY 指定实际使用的程序。插件和设备进程使用同一个 AGENT_INSIGHT_HOME。单独安装采集器或使用 Windows 采集脚本不会启动本机 RAS 通道。

终端插件直接读取同一设备的配置快照，通过已有持久化队列提交加载回执和异常事件。常驻客户端监听文件变化，按秒补扫，并通过设备 WebSocket 上报。安装探测不会发送加载回执。升级时请同时更新设备客户端和插件，随后重启 OpenCode。若仅采集可用，请检查客户端版本、设备在线状态、配置同步结果以及设备目录权限。

配置切换会撤销当前调用中的旧检测规则，下一次模型调用使用新配置。设备断线期间暂停自动干预，已持久化的事件在重连后补报。可在配置页核对实际加载版本，在对应 Trace 中查看告警、中断与恢复记录。

在客户端配置页向该设备同步 OpenCode 设置。首次安装若提示等待配置，先同步再打开终端。已打开的终端在下一次模型调用开始时检查配置版本。只有插件真实初始化检测器并提交匹配的凭据后，设备才发送 loaded。升级后重启 OpenCode，v2 后台服务在任务完成后执行 `opencode service restart`。

安装器在 OpenCode 配置目录的 `agents/ras-judge.md` 创建隐藏裁判，限制为两步并禁用所有工具。已有裁判配置会保留。安装器不会指定供应商、写入模型密钥或创建服务账号。

L3 调用时检查 OpenCode 已加载的 `ras-judge`。已有裁判指定了模型时沿用原配置，否则使用当前业务会话的模型。无法取得会话模型标识时，由 OpenCode 选择默认模型。L3 会向所选模型提交待判定的片段并产生额外模型调用。

`loaded` 表示检测配置已加载。开启语义检测后，检查满足起检长度的请求是否产生 `judge_started`，随后出现 `judge_normal` 或 L3 异常。若出现 `judge_failed` 或 `judge_timeout`，检查裁判定义、模型访问权限与连接。裁判调用失败时仍可使用 L1、L2 和 Trace 采集。故障试验仅使用试验固定快照，终端插件只采集 Trace。

终端的 L3 从 detection_start_chars 开始，每新增 semantic_eval_chars 个字符才可再次判定，取同一通道内同一片段最近 16384 个字符。每个插件实例同时最多一次判定，超时 30 秒，工具边界使旧判定失效。终端只上传消息、推理段、字符范围及判定和动作结果。每个会话最多自动干预一次。v1 直接请求原生弹窗。v2 安装器还会写入 `plugins/agent-insight-ras-toast/`，由当前会话的交互终端显示原生弹窗。服务与终端需共享本机状态目录（`XDG_STATE_HOME`，默认 `~/.local/state`）。无交互终端、切换到其他会话或未及时收到弹窗回执时会记录 `notify_failed`，仍会尝试中断与恢复。judge_started、anomaly、notified、interrupted、recovery_sent 分别代表开始判定、命中、通知请求成功、中断确认、恢复请求送达。确认任务恢复还要检查后续消息。

用原命令升级。安装时校验摘要及入口，校验失败则恢复原插件、上报程序、环境设置和版本清单。进程意外退出后重新执行命令以恢复未完成的事务。切换成功后自动清理旧 RAS 快照。保留用户插件和历史轨迹。升级期间不要手动改写安装文件。

终端事件 payload.channel 使用 `llm_output` 标识回答，使用 `llm_reasoning` 标识思考。两个通道独立累计并分别执行重复规则和语义判定。若门槛为 1000 字，同一调用内 600 字思考和 600 字回答均不触发检测。调用结束、工具调用及重试时清空两者。

设备离线或配置待同步时仍保留采集器。检查常驻设备服务及配置同步状态，恢复后重新打开 OpenCode。配置待同步时插件会短暂重试，无法确认当前策略时会暂停自动干预并撤销未决裁判。插件摘要与现有清单不符时安装器停止覆盖，请先保存本地修改并恢复托管文件。内部裁判会话不进入普通用户轨迹。异常和动作通过 anomaly_id 关联，trace_anchor 标识实际消息和片段。
