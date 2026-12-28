import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { AgentRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
import type { CallContext, WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../../../packages/core/foundation/storage/interfaces/transactional/session';
import type {
  ClaimedEvaluationTask, EvaluationTaskRecords, EvaluationTaskTransactionalRecords,
} from '../../../../packages/core/evaluation/interfaces/internal/evaluation-task-records';
import type {
  OptimizationSessionTransactionalRecords,
} from '../../../../packages/core/optimization/interfaces/internal/skill-optimization-sessions';
import { registerTransactions } from '../../../../packages/core/foundation/storage/runtime/operation-host';
import {
  diagnosisOptimizationKind as kind, runDiagnosisPlan,
} from '../../../../packages/core/optimization/application/diagnosis-copilot';
import type {
  DiagnosisRunDraft, DiagnosisRunEvent, DiagnosisRunInput,
} from '../../../../packages/core/optimization/interfaces/internal/diagnosis-copilot';
import type { ApiError } from '../../../../packages/core/foundation/common/errors/safe-error';
import { diagnosisCandidate } from '../../../../packages/core/optimization/application/skill-candidates';
import type {
  CandidateTransactionalRecords, StoredCandidate,
} from '../../../../packages/core/optimization/interfaces/internal/skill-candidates';
import type { CandidateRetest, SkillFiles, SkillReference } from '../../../../packages/core/optimization/interfaces/skill-optimization-service';
import { missing, skillWorkspaceError } from '../../../../packages/core/optimization/validation/skill-workspace-input';
import { scanWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-check';

type DiagnosisOutcome = { draft: DiagnosisRunDraft; candidate: StoredCandidate };

const lostLease = Symbol('diagnosis-optimization-lease-lost');

// Finish already queued diagnosis jobs without accepting new workbench sessions.
export function composeDiagnosisCopilot(options: {
  runner: TransactionRunner<WorkspaceContext>;
  sessions: OptimizationSessionTransactionalRecords;
  tasks: EvaluationTaskTransactionalRecords;
  candidates: CandidateTransactionalRecords;
  retest(context: WorkspaceContext, candidate: StoredCandidate): Promise<CandidateRetest>;
  reportRetestError(error: unknown, context: WorkspaceContext, runId: string): ApiError;
  runtime?: Pick<AgentRuntime, 'runWorkspace'>;
  instructions: string;
  resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
}) {
  const { sessions, tasks } = options;
  const storage = registerTransactions(options.runner, 'workspace', 'optimization.diagnosis-copilot');
  const finish = storage.transaction('save-run-draft', (db, context, task: ClaimedEvaluationTask, outcome: DiagnosisOutcome) => {
    const owner = { ...context, principalId: task.ownerId };
    const { draft, candidate } = outcome;
    return sessions.updateIn(db, owner, task.scopeKey, async row => {
      const result = { candidateId: candidate.id };
      if (row.diagnosisRunId !== task.id || !await tasks.finishIn(db, context, task, { result })) throw lostLease;
      await options.candidates.putIn(db, owner, candidate);
      row.draftSequence++;
      row.iterations.push({ summary: draft.summary, files: draft.files, draftNumber: row.draftSequence });
      row.messages.push({ id: task.id, role: 'agent', content: draft.summary, verification: draft.verification });
      return true;
    });
  });

  return {
    workerRecords: {
      ...tasks,
      async finish(context, task, outcome) {
        if ('error' in outcome) return tasks.finish(context, task, outcome);
        try {
          return await finish(context, task, outcome.result as DiagnosisOutcome);
        } catch (error) {
          if (error === lostLease) return false;
          throw error;
        }
      },
    } satisfies EvaluationTaskRecords,
    handlers: {
      async [kind](context: WorkspaceContext, task: ClaimedEvaluationTask) {
        const owner = { ...context, principalId: task.ownerId };
        const row = await sessions.read(owner, task.scopeKey);
        if (row.diagnosisRunId !== task.id || !row.diagnosisSource) throw missing();
        if (!options.runtime) throw skillWorkspaceError('OPTIMIZATION_RUNTIME_REQUIRED', 'unsupported-operation', 'The platform Agent runtime is unavailable.');
        const { files } = await options.resolveVersion(owner, row.base);
        async function append(event: DiagnosisRunEvent | { kind: 'restart' }) {
          if (!await tasks.appendView(context, task, event, 2048)) throw missing();
        }
        if (Array.isArray(task.view) && task.view.length) await append({ kind: 'restart' });
        const draft = await runDiagnosisPlan({
          context: owner, row, input: task.input as DiagnosisRunInput, original: files, inspect: scanWorkbenchStatic,
          run: options.runtime.runWorkspace, instructions: options.instructions, append,
        });
        const candidate = diagnosisCandidate({ sessionId: row.id, base: row.base, name: row.skillName, version: row.baseVersion,
          original: files, draft, source: row.diagnosisSource });
        if (!candidate.hasRetestableSource) {
          await append({ kind: 'behavior', status: 'skipped', reason: candidate.status === 'optimization_failed' ? 'static-check-failed' : 'no-source' });
          return { draft, candidate } satisfies DiagnosisOutcome;
        }
        await append({ kind: 'behavior', status: 'running' });
        let retest: CandidateRetest;
        try {
          retest = await options.retest(owner, candidate);
        } catch (error) {
          owner.signal?.throwIfAborted();
          if (error instanceof ApplicationError && error.definition.code === 'OPTIMIZATION_TEAM_RETEST_REQUIRED') {
            await append({ kind: 'behavior', status: 'skipped', reason: 'team-required' });
            return { draft, candidate: { ...candidate, requiresTeamRetest: true, hasRetestableSource: false } } satisfies DiagnosisOutcome;
          }
          const failure = options.reportRetestError(error, owner, task.id);
          await append({ kind: 'behavior', status: 'failed', error: failure });
          return { draft, candidate: { ...candidate, status: 'retest_failed', retestError: failure } } satisfies DiagnosisOutcome;
        }
        await append({ kind: 'behavior', status: 'completed', result: retest });
        return { draft, candidate: { ...candidate, retest, status: retest.passed ? 'retest_passed' : 'retest_failed' } } satisfies DiagnosisOutcome;
      },
    },
  };
}
