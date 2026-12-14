import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { terminalRequest } from '../communication/terminal-ras';
import { createTerminalThinking, type TerminalActions } from '../capabilities/ras/terminal-thinking';
import { openCodeTerminal } from '../../../../extensions/observation/agent-runtimes/opencode/terminal';
import collect, { setupOpenCodeV2 } from '../../../../extensions/observation/agent-runtimes/opencode/collector';

declare const __NATIVE_V2__: boolean;
const home = process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight');
function endpoint(scope: string) {
  if (!/^[a-f0-9]{24}$/.test(scope)) throw Error('INVALID_DEVICE_SCOPE');
  return join(home, 'device-client', scope, 'ras.sock');
}

/** Validate a bundled entry without registering hooks or acknowledging a configuration. */
async function insightCheck({ scope, live }: { scope: string; live: boolean }) {
  const socket = endpoint(scope);
  const stub: TerminalActions = { async judge() { return ''; }, record() {}, async recover() {} };
  createTerminalThinking({ enabled: false, detectors: { llm_thinking_loop: { enabled: false } } }, stub).close();
  if (!live) return;
  if (!existsSync(socket)) {
    if (existsSync(join(home, 'device-client', scope, 'service.json'))) throw Error('DEVICE_RAS_OFFLINE');
    console.warn('Collector only. RAS requires an online device and synchronized configuration.');
    return;
  }
  const snapshot = await terminalRequest(socket, { op: 'config' });
  createTerminalThinking(snapshot.config, stub).close();
}

/** Compose the independent collector and terminal observer only at the plugin entry. */
async function start(context: any) {
  const native = __NATIVE_V2__;
  const hooks: any = native ? await setupOpenCodeV2(context) : await collect(context);
  if (process.env.AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL || !existsSync(join(home, 'opencode-release.json'))) return hooks;
  const { scope } = JSON.parse(readFileSync(join(home, 'opencode-release.json'), 'utf8'));
  const path = endpoint(scope);
  if (!existsSync(path)) return hooks;
  let observer: ReturnType<typeof createTerminalThinking> | undefined;
  let loaded = '';
  const adapter = openCodeTerminal(context, native, {
    reset: id => observer?.reset(id), push: chunk => observer?.push(chunk),
  });
  const alerted = new Set<string>();
  const warn = () => console.warn('Agent Insight RAS: device communication or configuration unavailable');
  async function refresh() {
    try {
      const { receipt, config } = await terminalRequest(path, { op: 'config' });
      if (loaded === receipt.configVersion) return;
      const actions: TerminalActions = {
        judge: adapter.judge,
        record(finding, phase) {
          void terminalRequest(path, { op: 'event', receipt, finding, phase }).catch(warn);
        },
        async recover(finding, current) {
          const id = finding.session;
          if (!current() || alerted.has(id)) return;
          alerted.add(id);
          if (alerted.size > 256) alerted.delete(alerted.values().next().value!);
          const message = finding.level + ' 检测到思考循环，正在中断当前调用。';
          if (config.recovery?.notify_user_on_warning !== false) {
            const ok = await adapter.notify(message).catch(() => false);
            actions.record(finding, ok ? 'notified' : 'notify_failed');
          }
          if (!current() || !await adapter.stop(id)) { actions.record(finding, 'action_failed'); return; }
          actions.record(finding, 'interrupted');
          const sent = await adapter.steer(id, 'Agent Insight RAS ' + finding.level +
            ' 已中断重复推理。请基于已有证据继续，明确列出不确定项，避免重复核对。').catch(() => false);
          actions.record(finding, sent ? 'recovery_sent' : 'recovery_failed');
        },
      };
      const next = createTerminalThinking(config, actions);
      await terminalRequest(path, { op: 'loaded', receipt });
      observer?.close();
      observer = next;
      loaded = receipt.configVersion;
    } catch { warn(); }
  }
  await refresh();
  let pending = Promise.resolve();
  function consume(event: any) {
    pending = pending.then(async () => {
      if (event.type === 'session.step.started' || event.properties?.part?.type === 'step-start') await refresh();
      adapter.event(event);
    }).catch(warn);
    return pending;
  }
  if (!native) return { ...hooks, async event(input: any) {
    await Promise.all([consume(input.event), hooks?.event?.(input)]);
  } };
  const abort = new AbortController();
  void (async () => {
    for await (const event of context.event.subscribe({ signal: abort.signal })) await consume(event);
  })().catch(() => { if (!abort.signal.aborted) warn(); });
  return async () => { abort.abort(); observer?.close(); await hooks?.(); };
}
export default Object.assign(__NATIVE_V2__ ? { id: 'agent-insight.trace', setup: start } : start, { insightCheck });
