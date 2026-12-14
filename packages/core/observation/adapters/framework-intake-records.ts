import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { frameworkDigest } from '../application/stored-framework-intake';
import type { FrameworkIntakeLedger, FrameworkSessionState } from '../interfaces/internal/framework-intake';
import type { FrameworkContextItem } from '../interfaces/observation-framework-service';

type SessionKey = Pick<WorkspaceContext,'projectId'|'workspaceId'|'principalId'> & { id: string };
const columns = 'project_id,workspace_id,principal_id,session_key';
const conditions = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3 AND session_key=$4';
const params = (key: SessionKey) => [key.projectId,key.workspaceId,key.principalId,key.id];
const lock = stmt<'lock', SessionKey, { state_json: string }>('lock', 'observation.framework.lock',
  `SELECT state_json FROM observation_framework_sessions WHERE ${conditions}`, params);
const find = stmt<'read', SessionKey, { state_json: string }>('read', 'observation.framework.find',
  `SELECT state_json FROM observation_framework_sessions WHERE ${conditions}`, params);
const create = stmt<'write', SessionKey, never>('write', 'observation.framework.create',
  `INSERT INTO observation_framework_sessions (${columns},state_json) VALUES ($1,$2,$3,$4,'null')`, params);
const update = stmt<'write', SessionKey & { state: FrameworkSessionState }, never>('write', 'observation.framework.update',
  `UPDATE observation_framework_sessions SET state_json=$5 WHERE ${conditions}`, input => [...params(input),JSON.stringify(input.state)]);
const digests = stmt<'read', SessionKey, { digest: string; position: number }>('read', 'observation.framework.supplement-digests',
  `SELECT digest,position FROM observation_framework_context_items WHERE ${conditions} ORDER BY position`, params);
const read = stmt<'read', SessionKey, { body_json: string }>('read', 'observation.framework.read-supplements',
  `SELECT body_json FROM observation_framework_context_items WHERE ${conditions} ORDER BY position`, params);
const add = stmt<'write', SessionKey & { digest: string; item: FrameworkContextItem; position: number }, never>('write', 'observation.framework.add-supplement',
  `INSERT INTO observation_framework_context_items (${columns},digest,body_json,position) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  input => [...params(input),input.digest,JSON.stringify(input.item),input.position]);
const contextLimit = 512;

export function createFrameworkIntakeRecords(db: TransactionRunner<WorkspaceContext>): FrameworkIntakeLedger {
  const operations = registerTransactions(db, 'workspace', 'observation.intake');
  async function lockSession(storage: WriteSession, key: SessionKey) {
    const [known] = await storage.lockRows(lock, key, 'exclusive');
    if (!known) await storage.execute(create, key);
    const state = known && (JSON.parse(known.state_json) as FrameworkSessionState | null);
    return state ?? undefined;
  }
  const registerSession = operations.transaction('register-session', async (storage, context, id: string,
    transition: Parameters<FrameworkIntakeLedger['register']>[2]) => {
    const key = { ...context, id };
    const prior = await lockSession(storage, key);
    const state = transition(prior);
    if (prior !== state) await storage.execute(update, { ...key, state });
    return state;
  });
  const saveSupplements = operations.transaction('record-supplements', async (storage, context, id: string,
    items: readonly FrameworkContextItem[]) => {
    const key = { ...context, id };
    const state = await lockSession(storage, key);
    const rows = await storage.query(digests, key);
    let position = rows.at(-1)?.position ?? 0;
    const known = new Set(rows.map(row => row.digest));
    const fresh = [];
    let truncated = 0;
    for (const item of items) {
      const digest = frameworkDigest(item);
      if (known.has(digest)) continue;
      known.add(digest);
      if (position === contextLimit) { truncated++; continue; }
      fresh.push({ ...key, digest, item, position: ++position });
    }
    if (fresh.length) await storage.executeMany(add, fresh);
    return { state, stored: fresh.length, truncated };
  });
  const supplements = operations.snapshot('list-supplements', async (storage, context, id: string) =>
    (await storage.query(read, { ...context, id })).map(row => JSON.parse(row.body_json) as FrameworkContextItem));
  const readState = operations.snapshot('read-session', async (storage, context, id: string) => {
    const [known] = await storage.query(find, { ...context, id });
    if (known) return (JSON.parse(known.state_json) as FrameworkSessionState | null) ?? undefined;
  });

  async function retryCreation<T>(run: () => Promise<T>) {
    try { return await run(); } catch (error) {
      if (!hasStorageUniqueConflict(error, 'observation_framework_sessions_pkey')) throw error;
      return run();
    }
  }

  return {
    register: (context, id, transition) => retryCreation(() => registerSession(context, id, transition)),
    read: readState,
    recordSupplements: (context, id, items) => retryCreation(() => saveSupplements(context, id, items)),
    supplements,
  };
}
