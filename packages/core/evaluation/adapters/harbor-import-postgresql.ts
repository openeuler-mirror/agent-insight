import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { BenchmarkManifest } from '../interfaces/benchmark-service';
import type { HarborImportClaim, HarborImportRecords, HarborImportSource } from '../interfaces/harbor-import';

type Source = HarborImportSource & { projectId: string };
type Claim = HarborImportClaim & { projectId: string };
type ClockedClaim = Claim & { delayMs: number };
type Selection = { projectId: string; ids: readonly string[] };
const table = 'benchmark_harbor_imports';
const key = 'project_id=$1 AND dataset_id=$2';
const active = `${key} AND source_digest=$3 AND ticket=$4 AND available_at>clock_timestamp() AND manifest_json IS NULL`;
const sourceValues = (input: Source) => [input.projectId, input.id, input.digest];
const claimValues = (input: Claim) => [...sourceValues(input), input.ticket];
const clockValues = (input: ClockedClaim) => [...claimValues(input), input.delayMs];
const selection = (input: Selection) => [input.projectId, input.ids];
const register = statement<'write', Source, never>('write', 'harbor.import-register',
  `INSERT INTO ${table} (project_id,dataset_id,source_digest,available_at) VALUES ($1,$2,$3,clock_timestamp())
    ON CONFLICT (project_id,dataset_id) DO NOTHING`, sourceValues);
const readSources = statement<'read', Selection, { dataset_id: string; source_digest: string; retrying: boolean }>('read', 'harbor.import-sources',
  `SELECT dataset_id,source_digest,(attempts>0 AND ticket IS NULL AND manifest_json IS NULL) AS retrying
   FROM ${table} WHERE project_id=$1 AND dataset_id=ANY($2::varchar[])`, selection);
const selectPublished = statement<'read', Selection, { dataset_id: string; source_digest: string; manifest_json: string }>(
  'read', 'harbor.import-published', `SELECT dataset_id,source_digest,manifest_json FROM ${table}
    WHERE project_id=$1 AND dataset_id=ANY($2::varchar[]) AND manifest_json IS NOT NULL`, selection);
const selectDue = statement<'read', Selection, { dataset_id: string }>('read', 'harbor.import-due',
  `SELECT dataset_id FROM ${table} WHERE project_id=$1 AND dataset_id=ANY($2::varchar[])
    AND available_at<=clock_timestamp() AND manifest_json IS NULL ORDER BY available_at,dataset_id LIMIT 1`, selection);
const claim = statement<'write', ClockedClaim, never>('write', 'harbor.import-claim',
  `UPDATE ${table} SET ticket=$4, available_at=clock_timestamp()+($5::integer * interval '1 millisecond'), attempts=attempts+1
    WHERE ${key} AND source_digest=$3 AND available_at<=clock_timestamp() AND manifest_json IS NULL`, clockValues);
const renew = statement<'write', ClockedClaim, never>('write', 'harbor.import-renew',
  `UPDATE ${table} SET available_at=clock_timestamp()+($5::integer * interval '1 millisecond') WHERE ${active}`, clockValues);
const publish = statement<'write', Claim & { manifest: BenchmarkManifest }, never>('write', 'harbor.import-publish',
  `UPDATE ${table} SET ticket=NULL, manifest_json=$5 WHERE ${active}`, input => [...claimValues(input), JSON.stringify(input.manifest)]);
const retry = statement<'write', ClockedClaim, never>('write', 'harbor.import-retry',
  `UPDATE ${table} SET ticket=NULL, available_at=clock_timestamp()+($5::integer * interval '1 millisecond') WHERE ${active}`, clockValues);

export function createHarborImportRecords(runner: TransactionRunner<WorkspaceContext>): HarborImportRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.harbor-import');
  return {
    register: storage.transaction('register', async (session, { projectId }, sources) => {
      const sorted = [...sources].sort((a, b) => a.id.localeCompare(b.id));
      for (const source of sorted) await session.execute(register, { projectId, ...source });
      const rows = await session.query(readSources, { projectId, ids: sorted.map(source => source.id) });
      const digests = new Map(rows.map(row => [row.dataset_id, row.source_digest]));
      return sorted.filter(source => digests.get(source.id) !== source.digest).map(source => source.id);
    }),
    published: storage.snapshot('published', async (session, { projectId }, ids) =>
      (await session.query(selectPublished, { projectId, ids })).map(row => ({
        id: row.dataset_id, digest: row.source_digest, manifest: JSON.parse(row.manifest_json) as BenchmarkManifest,
      }))),
    states: storage.snapshot('states', async (session, { projectId }, ids) => (await session.query(readSources, { projectId, ids }))
      .map(row => ({ id: row.dataset_id, digest: row.source_digest, retrying: !!row.retrying }))),
    due: storage.snapshot('due', async (session, { projectId }, ids) =>
      (await session.query(selectDue, { projectId, ids }))[0]?.dataset_id),
    claim: storage.transaction('claim', async (session, { projectId }, input, delayMs) =>
      (await session.execute(claim, { projectId, ...input, delayMs })).affectedRows === 1),
    renew: storage.transaction('renew', async (session, { projectId }, input, delayMs) =>
      (await session.execute(renew, { projectId, ...input, delayMs })).affectedRows === 1),
    publish: storage.transaction('publish', async (session, { projectId }, input, manifest) =>
      (await session.execute(publish, { projectId, ...input, manifest })).affectedRows === 1),
    retry: storage.transaction('retry', async (session, { projectId }, input, delayMs) => {
      await session.execute(retry, { projectId, ...input, delayMs });
    }),
  };
}
