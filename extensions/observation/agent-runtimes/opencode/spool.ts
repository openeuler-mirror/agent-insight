import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { applyInferenceGatewayRecords, createStateBuilder, listJsonlFiles, mergeGraph } from './spool-records.mjs';
import type { OpenCodeRun } from './otlp';

interface Signal {
  time: number;
  status: NonNullable<OpenCodeRun['status']>;
  explicit: boolean;
}
const timestamp = (value: unknown) => typeof value === 'number' ? value : Date.parse(String(value ?? ''));
const executionStatuses = new Set(['success', 'failed', 'interrupted']);

export function isOpenCodeProcessAlive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function openCodeSpoolFiles(directory: string): string[] {
  return listJsonlFiles(directory);
}

export async function readOpenCodeRuns(files: readonly string[], now = Date.now(), isAlive = isOpenCodeProcessAlive,
  gatewayDirectory?: string) {
  const builder = createStateBuilder();
  const signals = new Map<string, Signal[]>();
  const failures = new Map<string, number>();
  const activity = new Map<string, { time: number; pid?: number }>();
  const sessionTraces = new Set<string>();
  for (const file of files) {
    let pid: number | undefined;
    let sessionTrace = false;
    const stream = createReadStream(file, { encoding: 'utf8' });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of lines) {
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      if (record.kind === 'plugin.start') {
        if (Number.isSafeInteger(record.payload?.pid) && record.payload.pid > 0) pid = record.payload.pid;
        sessionTrace = record.payload?.sessionTrace === true;
      }
      const sid = record.sessionID;
      const at = timestamp(record.t);
      if (typeof sid === 'string' && Number.isSafeInteger(at)) {
        if (sessionTrace) sessionTraces.add(sid);
        const previous = activity.get(sid);
        if (!previous || at >= previous.time) activity.set(sid, { time: at, pid });
        const kind = record.payload?.type;
        if (kind === 'session.error') failures.set(sid, Math.max(at, failures.get(sid) ?? 0));
        const idle = kind === 'session.idle' || kind === 'session.status' && record.payload?.event?.properties?.status?.type === 'idle';
        const explicit = record.kind === 'execution.terminal' && executionStatuses.has(record.payload?.status);
        if (explicit || idle) {
          const current = signals.get(sid) ?? [];
          current.push({ time: at, status: explicit ? record.payload.status : 'success', explicit });
          signals.set(sid, current);
        }
      }
      builder.ingest(record);
    }
  }
  const state = builder.finish();
  if (gatewayDirectory) applyInferenceGatewayRecords(state, gatewayDirectory);
  const runs: OpenCodeRun[] = [];
  const parentSessions = Object.fromEntries(state.sessionParent) as Record<string, string>;
  let watching = false;
  let settleAt = Infinity;
  const childSessions = new Set<string>();
  for (const children of state.children.values() as Iterable<Set<string>>) {
    for (const child of children) childSessions.add(child);
  }
  for (const sessionId of state.sessions.keys() as Iterable<string>) {
    if (state.sessionParent.has(sessionId) || childSessions.has(sessionId)) continue;
    const interactions: OpenCodeRun['interactions'] = mergeGraph(state, sessionId);
    const turns = interactions.filter(item => item.role === 'user' && !item.subagent_session_id && item.messageID &&
      Number.isSafeInteger(item.timeInfo?.created)).sort((a, b) => a.timeInfo!.created! - b.timeInfo!.created!);
    for (const [index, turn] of turns.entries()) {
      const startedAt = turn.timeInfo!.created!;
      const next = turns[index + 1]?.timeInfo?.created ?? Infinity;
      const messages = interactions.filter(message => {
        const at = message.timeInfo?.created;
        return at !== undefined && at >= startedAt && at < next;
      });
      const target = (signals.get(sessionId) ?? []).filter(signal => signal.time >= startedAt && signal.time < next);
      const terminal = target.find(signal => signal.explicit) ?? target.find(signal => !signal.explicit);
      const finalAssistant = messages.filter(message => message.role === 'assistant' && !message.subagent_session_id).at(-1);
      const last = activity.get(sessionId);
      const lastError = failures.get(sessionId) ?? 0;
      const nativeTime = finalAssistant?.timeInfo?.completed ?? startedAt;
      const idleFinished = terminal && (terminal.explicit || nativeTime <= terminal.time + 250);
      const processStopped = !idleFinished && last && (last.pid !== undefined && !isAlive(last.pid) || next !== Infinity);
      const endedAt = idleFinished ? Math.max(nativeTime, terminal.time) : processStopped
        ? Math.min(next, Math.max(startedAt, nativeTime, last.time)) : undefined;
      const status = idleFinished ? terminal.explicit ? terminal.status :
        (finalAssistant?.status === 'error' || lastError >= startedAt && lastError <= terminal.time && lastError >= nativeTime
          ? 'failed' : 'success') : processStopped ? 'interrupted' : undefined;
      if (endedAt === undefined || now < endedAt + 500) watching = true;
      if (endedAt !== undefined && now < endedAt + 500) settleAt = Math.min(settleAt, endedAt + 500);
      runs.push({ sessionId, turnId: turn.messageID!, startedAt, parentSessions, interactions: messages,
        ...(endedAt !== undefined && now >= endedAt + 500 && { endedAt, status }) });
    }
  }
  return { runs, sessionTraces, watching, settleAt, processes: new Set([...activity.values()].map(value => value.pid).filter((pid): pid is number => pid !== undefined)) };
}
