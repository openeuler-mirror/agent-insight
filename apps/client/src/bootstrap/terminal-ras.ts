import { randomUUID } from 'node:crypto';
import { serveTerminalRas } from '../communication/terminal-ras';
import type { LocalRasReceipt } from '../capabilities/ras/ras-config';
import type { RasEventInput } from '../../../../packages/core/observation/interfaces/observation-ras-service';

type Snapshot = { receipt: LocalRasReceipt; config: unknown };
const phases = ['judge_started', 'judge_normal', 'judge_timeout', 'judge_failed', 'judge_expired',
  'anomaly', 'notified', 'notify_failed', 'interrupted', 'action_failed', 'recovery_sent', 'recovery_failed'];

/** Bind proofs and events to the local device, never to caller-supplied platform credentials. */
export function attachTerminal(directory: string, signal: AbortSignal, load: () => Promise<Snapshot | undefined>,
  loaded: (receipt: LocalRasReceipt) => Promise<void>, publish: (events: RasEventInput[]) => Promise<string>) {
  return serveTerminalRas(directory, signal, async value => {
    const snapshot = await load();
    if (!snapshot && value.op === 'config') return { pending: true };
    if (!snapshot) throw Error('MISSING_CONFIGURATION');
    const { receipt, config } = snapshot;
    if (value.op === 'config') return { receipt, config };
    if (!Object.entries(receipt).every(([key, expected]) => value.receipt?.[key] === expected)) throw Error('INVALID_RECEIPT');
    if (value.op === 'loaded') return loaded(receipt);
    const { session, message, part, level, fault, start, end, channel = 'llm_reasoning' } = value.finding;
    const { phase } = value;
    if (value.op !== 'event' || !['llm_reasoning', 'llm_output'].includes(channel) || !phases.includes(phase) ||
        ![session, message, part].every(v => typeof v === 'string' && /^[\w.:-]{1,180}$/.test(v)) ||
        !['L1/L2', 'L1', 'L2', 'L3'].includes(level) || !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation'].includes(fault) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw Error('INVALID_EVENT');
    const judge = phase.startsWith('judge_');
    const { mode, count, threshold, period } = value.finding;
    const local = level === 'L1' || level === 'L2';
    if (local && (judge || fault !== 'text_repetition' || !Number.isSafeInteger(count) ||
        !Number.isSafeInteger(threshold) || threshold < 2 || count < threshold || count > end - start ||
        (level === 'L1' ? mode !== 'suffix_cycle' || !Number.isSafeInteger(period) || period < 10 || period > 150 :
          mode !== 'similar_clauses' || period !== undefined))) throw Error('INVALID_EVENT');
    const anomaly = phase === 'anomaly';
    const action = phase.startsWith('recover') ? 'push_steering' : phase.startsWith('not') ? 'notify_user' : 'abort_stream';
    return publish([{ taskId: session, deliveryId: randomUUID(), framework: 'opencode', rasSessionKey: session,
      type: judge ? 'observation' : anomaly ? 'anomaly' : 'action_result',
      severity: judge ? 'info' : level === 'L1' ? 'low' : level === 'L2' ? 'medium' : 'critical', summary: level + ' ' + phase,
      ...(!judge && { anomalyKind: level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop', actionTypes: action }),
      payload: { phase, level, channel, primary_fault: fault, message, part, start, end, configVersion: receipt.configVersion,
        ...(local && { mode, count, threshold, ...(level === 'L1' && { period }) }),
        ...(!judge && !anomaly && { action, ok: !phase.endsWith('failed') }) } }]);
  });
}
