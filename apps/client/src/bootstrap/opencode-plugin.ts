import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { watchDeviceFiles } from '../communication/device-spool';
import { terminalEvent } from './terminal-ras';
import { terminalSnapshot, enqueueTerminal, probeTerminal } from '../communication/terminal-ras';
import { createRecovery, createTerminalThinking, type TerminalActions } from '../capabilities/ras/terminal-thinking';
import { openCodeTerminal, internalJudges } from '../../../../extensions/observation/agent-runtimes/opencode/terminal';
import collect, { setupOpenCodeV2 } from '../../../../extensions/observation/agent-runtimes/opencode/collector';

declare const __NATIVE_V2__: boolean;
const home = process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight');
function endpoint(scope: string) {
  if (!/^[a-f0-9]{24}$/.test(scope)) throw Error('INVALID_DEVICE_SCOPE');
  return join(home, 'device-client', scope);
}

/** Validate a bundled entry without registering hooks or acknowledging a configuration. */
async function insightCheck({ scope, live }: { scope: string; live: boolean }) {
  const root = endpoint(scope);
  const stub: TerminalActions = { async judge() { return ''; }, record() {}, async recover() {} };
  createTerminalThinking({ enabled: false, detectors: { llm_thinking_loop: { enabled: false } } }, stub).close();
  if (!live) return;
  if (!existsSync(root)) {
    console.warn('Collector only. RAS requires an online device and synchronized configuration.');
    return;
  }
  const snapshot = await probeTerminal(root).catch(() => undefined);
  if (!snapshot) {
    console.warn('Collector only. RAS unavailable. Check device version, synchronized policy and queue permissions.');
    return;
  }
  createTerminalThinking(snapshot.config, stub).close();
}

/** Compose the independent collector and terminal observer only at the plugin entry. */
async function start(context: any) {
  const native = __NATIVE_V2__;
  const judges = internalJudges();
  const hooks: any = native ? await setupOpenCodeV2(context, judges.excludes) : await collect(context, judges.excludes);
  // Trial processes retain collection but the runner alone owns the fixed detection snapshot.
  if (process.env.AGENT_INSIGHT_OPENCODE_FAULT_TRIAL === '1' || process.env.AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL ||
      !existsSync(join(home, 'opencode-release.json'))) return hooks;
  try { return await attachRas(context, native, hooks, judges); }
  catch {
    console.warn('Agent Insight RAS unavailable. Collector only. Check the release manifest and device configuration.');
    return hooks;
  }
}

/** Keep collector hooks usable even if optional RAS initialization fails. */
async function attachRas(context: any, native: boolean, hooks: any, judges: ReturnType<typeof internalJudges>) {
  const { scope, judgeDigest } = JSON.parse(readFileSync(join(home, 'opencode-release.json'), 'utf8'));
  const path = endpoint(scope);
  if (!existsSync(join(path, 'service.json'))) return hooks;
  let observer: ReturnType<typeof createTerminalThinking> | undefined;
  let loaded = '';
  const configRoot = process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
  const judgeFile = join(configRoot, 'agents', 'ras-judge.md');
  let inheritModel = false;
  if (judgeDigest) {
    try { inheritModel = createHash('sha256').update(readFileSync(judgeFile)).digest('hex') === judgeDigest; }
    catch { console.warn('Agent Insight L3 judge missing. Reinstall the OpenCode collector.'); }
  }
  const adapter = openCodeTerminal(context, native, {
    reset: id => observer?.reset(id), push: chunk => observer?.push(chunk),
  }, judges, inheritModel);
  const recovery = createRecovery(adapter);
  const warn = () => console.warn('Agent Insight RAS unavailable. Check device version, connectivity and configuration.');
  /** Invalidate both live streams and outstanding judge requests when policy cannot be confirmed. */
  function suspend() {
    adapter.invalidate();
    observer?.close();
    observer = undefined;
    loaded = '';
  }
  /** Invalidate all active steps on change. Only a new step may activate the replacement. */
  async function refresh(checkOnly = false) {
    try {
      let snapshot = await terminalSnapshot(path);
      if (checkOnly) {
        if (!snapshot || loaded !== JSON.stringify(snapshot.receipt)) suspend();
        return;
      }
      if (!snapshot) {
        suspend();
        for (const delay of [50, 150, 300]) {
          await new Promise(resolve => setTimeout(resolve, delay));
          snapshot = await terminalSnapshot(path);
          if (snapshot) break;
        }
        if (!snapshot) {
          console.warn('Agent Insight RAS pending. Automatic intervention paused until configuration is available.');
          return;
        }
      }
      const { receipt, config } = snapshot;
      const version = JSON.stringify(receipt);
      if (loaded === version) return;
      suspend();
      const accepted = new WeakMap<object, Promise<boolean>>();
      const actions: TerminalActions = {
        judge: adapter.judge,
        record(finding, phase) {
          if (phase === 'judge_failed' || phase === 'judge_timeout') {
            console.warn('Agent Insight L3 unavailable. Check ras-judge, model access and provider connectivity.');
          }
          const saved = enqueueTerminal(path, receipt, terminalEvent(finding, phase, receipt.configVersion))
            .then(() => true, () => { if (observer === next) suspend(); warn(); return false; });
          if (phase === 'anomaly') accepted.set(finding, saved);
        },
        async recover(finding, current) {
          // Require durable enqueue under the active policy before any intervention.
          if (!await accepted.get(finding) || observer !== next || !current()) return;
          const settings = config as { recovery?: { notify_user_on_warning?: boolean } };
          await recovery(finding, current, actions.record, settings.recovery?.notify_user_on_warning !== false,
            () => observer === next);
        },
      };
      const next = createTerminalThinking(config, actions);
      try { await enqueueTerminal(path, receipt); } catch (error) { next.close(); throw error; }
      observer = next;
      loaded = version;
    } catch { suspend(); warn(); }
  }
  await refresh();
  let pending = Promise.resolve();
  const abort = new AbortController();
  let checking = false;
  function check() {
    if (!observer || checking || abort.signal.aborted) return;
    checking = true;
    pending = pending.then(() => refresh(true)).finally(() => { checking = false; });
  }
  watchDeviceFiles(path, name => name.startsWith('ready-') || name === 'service.json', check, abort.signal);
  watchDeviceFiles(join(path, 'ras-config'), name => name.startsWith('opencode.'), check, abort.signal);
  function consume(event: any) {
    if (judges.excludes(event)) return Promise.resolve();
    pending = pending.then(async () => {
      if (event.type === 'session.step.started' || event.properties?.part?.type === 'step-start') await refresh();
      adapter.event(event);
    }).catch(warn);
    return pending;
  }
  if (!native) return { ...hooks, async event(input: any) {
    await Promise.all([consume(input.event), hooks?.event?.(input)]);
  } };
  void (async () => {
    for await (const event of context.event.subscribe({ signal: abort.signal })) await consume(event);
  })().finally(() => { abort.abort(); suspend(); }).catch(() => { if (!abort.signal.aborted) warn(); });
  return async () => { abort.abort(); observer?.close(); await hooks?.(); };
}
export default Object.assign(__NATIVE_V2__ ? { id: 'agent-insight.trace', setup: start } : start, { insightCheck });
