import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { evaluationOperationKey, parseEvaluationScores, requestError } from '../validation/evaluation-request-input';

type Project = { projectId: string };
type ScoreKey = Project & { skill: string };
type Operation = Project & { ownerId: string; key: string };
const operationValues = (input: Operation) => [input.projectId, input.ownerId, input.key];

const createGuard = statement<'write', Project, never>('write', 'evaluation.external-score-create-guard',
  'INSERT INTO evaluation_external_score_import_guard (project_id) VALUES ($1) ON CONFLICT DO NOTHING', i => [i.projectId]);
const lockGuard = statement<'lock', Project, Project>('lock', 'evaluation.external-score-lock-guard',
  'SELECT project_id FROM evaluation_external_score_import_guard WHERE project_id=$1', i => [i.projectId]);
const receipt = statement<'read', Operation, { request_digest: string; result_count: number }>('read', 'evaluation.external-score-receipt',
  'SELECT request_digest, result_count FROM evaluation_external_score_imports WHERE project_id=$1 AND owner_id=$2 AND operation_key=$3',
  operationValues);
const saveScores = statement<'write', Project & { scores: Readonly<Record<string, number>> }, never>('write', 'evaluation.external-score-save',
  `INSERT INTO evaluation_external_skill_scores (project_id, skill_name, score)
    SELECT $1, item.key, item.value::double precision FROM json_each_text($2::json) item
    ON CONFLICT (project_id, skill_name) DO UPDATE SET score=EXCLUDED.score`,
  i => [i.projectId, JSON.stringify(i.scores)], {
    sql: `INSERT INTO evaluation_external_skill_scores (project_id, skill_name, score) SELECT $1, item.k, CAST(JSON_VALUE($2,CONCAT('$.',JSON_QUOTE(item.k))) AS DOUBLE)

      FROM JSON_TABLE(JSON_KEYS($2),'$[*]' COLUMNS(k VARCHAR(512) PATH '$')) item
      ON CONFLICT (project_id, skill_name) DO UPDATE
      SET score=EXCLUDED.score`
  });
const count = statement<'read', Project, { total: number }>('read', 'evaluation.external-score-count',
  'SELECT count(*)::integer AS total FROM evaluation_external_skill_scores WHERE project_id=$1', i => [i.projectId]);
const saveReceipt = statement<'write', Operation & { digest: string; count: number }, never>('write', 'evaluation.external-score-save-receipt',
  'INSERT INTO evaluation_external_score_imports (project_id, owner_id, operation_key, request_digest, result_count) VALUES ($1,$2,$3,$4,$5)',
  i => [...operationValues(i), i.digest, i.count]);
const lookup = statement<'read', ScoreKey, { score: number }>('read', 'evaluation.external-score-read',
  'SELECT score FROM evaluation_external_skill_scores WHERE project_id=$1 AND skill_name=$2', i => [i.projectId, i.skill]);

export function createExternalScoreImports(runner: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.external-score');
  const importScoresOperation = storage.transaction('import-scores',
    async (
      session, _context,
      operation: { projectId: string; ownerId: string; key: string; },
      digest: string,
      scores: any,
    ) => {
      await session.execute(createGuard, operation);
      await session.lockRows(lockGuard, operation, 'exclusive');
      const [previous] = await session.query(receipt, operation);
      if (previous) {
        if (previous.request_digest !== digest) throw requestError('EVALUATION_REQUEST_CONFLICT', 'conflict', '幂等键已用于其他请求。');
        return { count: previous.result_count };
      }
      await session.execute(saveScores, { ...operation, scores });
      const [{ total }] = await session.query(count, operation);
      await session.execute(saveReceipt, { ...operation, digest, count: total });
      return { count: total };
    });
  const readScoreOperation = storage.snapshot('read-score',
    async (session, context, skill: string) =>
      (await session.query(lookup, { projectId: context.projectId, skill }))[0]?.score);

  return {
    async importScores(context: WorkspaceContext, input: Readonly<Record<string, number>>, key: string) {
      evaluationOperationKey(key);
      const scores = parseEvaluationScores({ scores: input });
      const entries = Object.entries(scores).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const digest = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
      const operation = { projectId: context.projectId, ownerId: context.principalId, key };
      return importScoresOperation(context, operation, digest, scores);
    },
    async readScore(context: WorkspaceContext, skill: string) {
      if (!skill.trim() || skill.length > 256 || skill.includes('\0')) return undefined;
      return readScoreOperation(context, skill);
    },
  };
}
