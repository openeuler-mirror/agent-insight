import { randomUUID } from 'node:crypto';
import type { RasEventInput } from '../../../../packages/core/observation/interfaces/observation-ras-service';
import { terminalPhases as phases, type Finding, type TerminalPhase } from '../capabilities/ras/terminal-thinking';

/** Project only bounded detector evidence into the platform event. Never persist raw output. */
export function terminalEvent(finding: Finding, phase: TerminalPhase, configVersion: string,
  occurredAt = new Date().toISOString(), deliveryId: string = randomUUID()): RasEventInput {
  const { session, message, part, level, fault, start, end, channel = 'llm_reasoning', anomalyId } = finding;
  if (anomalyId !== undefined && (typeof anomalyId !== 'string' || !/^[a-f0-9-]{36}$/.test(anomalyId))) throw Error('INVALID_EVENT');
  if (occurredAt !== undefined && (typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt)) ||
      Date.parse(occurredAt) - Date.now() > 60_000)) throw Error('INVALID_EVENT');
  if (!['llm_reasoning', 'llm_output'].includes(channel) || !phases.includes(phase) ||
      ![session, message, part].every(v => typeof v === 'string' && /^[\w.:-]{1,180}$/.test(v)) ||
      !['L1/L2', 'L1', 'L2', 'L3'].includes(level) || !['normal', 'unknown', 'text_repetition', 'semantic_deadlock', 'text_degradation'].includes(fault) ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw Error('INVALID_EVENT');
  const judge = phase.startsWith('judge_');
  const { mode, count, threshold, period } = finding;
  const local = level === 'L1' || level === 'L2';
  if (local && (judge || fault !== 'text_repetition' || typeof count !== 'number' || typeof threshold !== 'number' || !Number.isSafeInteger(count) ||
      !Number.isSafeInteger(threshold) || threshold < 2 || count < threshold || count > end - start ||
      (level === 'L1' ? mode !== 'suffix_cycle' || typeof period !== 'number' || !Number.isSafeInteger(period) || period < 10 || period > 150 :
        mode !== 'similar_clauses' || period !== undefined))) throw Error('INVALID_EVENT');
  const anomaly = phase === 'anomaly';
  const action = phase.startsWith('recover') ? 'push_steering' : phase.startsWith('not') ? 'notify_user' : 'abort_stream';
  return { taskId: session, ...(occurredAt && { ts: occurredAt }), deliveryId, framework: 'opencode', rasSessionKey: session,
    type: judge ? 'observation' : anomaly ? 'anomaly' : 'action_result',
    severity: judge ? 'info' : level === 'L1' ? 'low' : level === 'L2' ? 'medium' : 'critical', summary: level + ' ' + phase,
    ...(!judge && { anomalyKind: level === 'L3' ? 'llm_thinking_dead_loop' : 'llm_thinking_loop', actionTypes: action }),
    payload: { phase, level, channel, primary_fault: fault, message, part, start, end,
      trace_anchor: { message_id: message, part_id: part, channel },
      ...(anomalyId && { anomaly_id: anomalyId }), configVersion,
      ...(local && { mode, count, threshold, ...(level === 'L1' && { period }) }),
      ...(!judge && !anomaly && { action, ok: !phase.endsWith('failed') }) } };
}
