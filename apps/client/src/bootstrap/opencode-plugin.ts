import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { terminalRequest } from '../communication/terminal-ras';
import { createRecovery, createTerminalThinking, type TerminalActions } from '../capabilities/ras/terminal-thinking';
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
    console.warn('Collector only. RAS requires an online device and synchronized configuration.');
    return;
  }
  const snapshot = await terminalRequest(socket, { op: 'config' }).catch(() => undefined);
  if (!snapshot) {
    console.warn('Collector only. Check device connectivity and restart OpenCode to retry RAS.');
    return;
  }
  if ('pending' in snapshot) {
    console.warn('RAS pending. Synchronize OpenCode settings in Insight before use.');
    return;
  }
  createTerminalThinking(snapshot.config, stub).close();
}

/** Compose the independent collector and terminal observer only at the plugin entry. */
async function start(context: any) {
  const native = __NATIVE_V2__;
  const hooks: any = native ? await setupOpenCodeV2(context) : await collect(context);
  if (process.env.AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL || !existsSync(join(home, 'opencode-release.json'))) return hooks;
  try { return await attachRas(context, native, hooks); }
  catch {
    console.warn('Agent Insight RAS unavailable. Collector only. Check the release manifest and device configuration.');
    return hooks;
  }
}

/** Keep collector hooks usable even if optional RAS initialization fails. */
async function attachRas(context: any, native: boolean, hooks: any) {
  const { scope } = JSON.parse(readFileSync(join(home, 'opencode-release.json'), 'utf8'));
  const path = endpoint(scope);
  if (!existsSync(path) && !existsSync(join(home, 'device-client', scope, 'service.json'))) return hooks;
  let observer: ReturnType<typeof createTerminalThinking> | undefined;
  let loaded = '';
  const adapter = openCodeTerminal(context, native, {
    reset: id => observer?.reset(id), push: chunk => observer?.push(chunk),
  });
  const recovery = createRecovery(adapter);
  const warn = () => console.warn('Agent Insight RAS: device communication or configuration unavailable');
  async function refresh() {
    try {
      const snapshot = await terminalRequest(path, { op: 'config' });
      if ('pending' in snapshot) { observer?.close(); observer = undefined; loaded = ''; return; }
      const { receipt, config } = snapshot;
      if (loaded === receipt.configVersion) return;
      const actions: TerminalActions = {
        judge: adapter.judge,
        record(finding, phase) {
          void terminalRequest(path, { op: 'event', receipt, finding, phase }).catch(warn);
        },
        recover: (finding, current) => recovery(finding, current, actions.record, (config as { recovery?: { notify_user_on_warning?: boolean } }).recovery?.notify_user_on_warning !== false),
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
