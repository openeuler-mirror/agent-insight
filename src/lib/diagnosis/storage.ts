import path from 'node:path';
import { resolveAgentInsightDataPath } from '@/lib/env';
import { sanitizeUserSlug } from '@/lib/engine/general-agent/workspace';
import { agentDebugRunId } from './run-id';
import type { RunStatus } from './presentation';

export function agentDebugStorageRoot() {
  return resolveAgentInsightDataPath('agent-debug');
}

export function metadataFile(dir: string) {
  return path.join(path.dirname(dir), '.agent-debug-runs', path.basename(dir) + '.json');
}

export function runStorageRoot(user: string) {
  const slug = sanitizeUserSlug(user);
  return path.join(agentDebugStorageRoot(), slug);
}

export function runDirectory(user: string, id: string) {
  if (!agentDebugRunId.test(id)) throw new Error('无效的运行编号');
  return path.join(runStorageRoot(user), 'agent-debug-' + id);
}

export function isActiveRun(status: RunStatus) {
  return status === 'queued' || status === 'running' || status === 'stopping';
}

export function hasExpiredLease(state: { status: RunStatus; leaseUntil?: number }, now = Date.now()) {
  return isActiveRun(state.status) && (state.leaseUntil ?? 0) <= now;
}
