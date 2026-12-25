import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { AgentRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
import { randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../../../packages/core/foundation/storage/interfaces/transactional/session';
import type { WorkbenchTransactionalRecords } from '../../../../packages/core/evaluation/interfaces/internal/workbench-native-records';
import { workbenchNativeIds } from '../../../../packages/core/evaluation/application/workbench-native';
import type {
  ClaimedEvaluationTask, EvaluationTaskRecord, EvaluationTaskRecords, EvaluationTaskTransactionalRecords,
} from '../../../../packages/core/evaluation/interfaces/internal/evaluation-task-records';
import type {
  OptimizationSessionTransactionalRecords, StoredOptimizationSession,
} from '../../../../packages/core/optimization/interfaces/internal/skill-optimization-sessions';
import { registerTransactions } from '../../../../packages/core/foundation/storage/runtime/operation-host';
import {
  confirmedDiagnosisPlan, createDiagnosisCopilot, diagnosisOptimizationKind as kind, diagnosisRunActive, runDiagnosisPlan,
} from '../../../../packages/core/optimization/application/diagnosis-copilot';
import type {
  DiagnosisRunDraft, DiagnosisRunEvent, DiagnosisRunInput,
} from '../../../../packages/core/optimization/interfaces/internal/diagnosis-copilot';
import type { ApiError } from '../../../../packages/core/foundation/common/errors/safe-error';
import { diagnosisCandidate } from '../../../../packages/core/optimization/application/skill-candidates';
import type {
  CandidateTransactionalRecords, OptimizationDiagnosis, StoredCandidate,
} from '../../../../packages/core/optimization/interfaces/internal/skill-candidates';
import type { CandidateRetest, DiagnosisOptimizationRun, SkillFiles, SkillReference } from '../../../../packages/core/optimization/interfaces/skill-optimization-service';
import { missing, skillWorkspaceError } from '../../../../packages/core/optimization/validation/skill-workspace-input';
import { scanWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-check';

type DiagnosisOutcome = { draft: DiagnosisRunDraft; candidate: StoredCandidate };

const lostLease = Symbol('diagnosis-optimization-lease-lost');

function runView(task: EvaluationTaskRecord): DiagnosisOptimizationRun {
  const history = task.view as Array<DiagnosisOptimizationRun['events'][number] | { kind: 'restart'; sequence: number }>;
  const offset = history.reduce((start, event, index) => event.kind === 'restart' ? index + 1 : start, 0);
  const events = history.slice(offset) as DiagnosisOptimizationRun['events'];
  return { id: task.id, state: task.state, events, error: task.error,
    candidateId: (task.result as { candidateId?: string } | undefined)?.candidateId };
}

export function composeDiagnosisCopilot(options: {
  projectId: string;
  runner: TransactionRunner<WorkspaceContext>;
  workbench: WorkbenchTransactionalRecords;
  sessions: OptimizationSessionTransactionalRecords;
  tasks: EvaluationTaskTransactionalRecords;
  candidates: CandidateTransactionalRecords;
  retest(context: WorkspaceContext, candidate: StoredCandidate): Promise<CandidateRetest>;
  reportRetestError(error: unknown, context: WorkspaceContext, runId: string): ApiError;
  runtime?: Pick<AgentRuntime, 'runWorkspace'>;
  instructions: string;
  diagnose(context: WorkspaceContext, id: string): Promise<OptimizationDiagnosis>;
  resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
}) {
  const { workbench, sessions, tasks } = options;
  const storage = registerTransactions(options.runner, 'workspace', 'optimization.diagnosis-copilot');
  const insert = storage.transaction('import-plan', async (db, context, row: StoredOptimizationSession, files: SkillFiles) => {
    const id = row.diagnosisSource!.workbenchId;
    if (!await sessions.insertIn(db, context, row)) return workbench.getSessionIn(db, context, id);
    return workbench.createSessionIn(db, context, {
      id, diagnosisId: row.diagnosisSource!.id, title: row.title, skillName: row.skillName, workVersion: row.baseVersion, activeView: 'optimization',
      optSessionId: row.id, stage: 'ready', source: 'management', updatedAt: row.updatedAt, files, messages: [], tasks: [],
    });
  });
  const start = storage.transaction('confirm-plan', (db, context, sessionId: string, workbenchId: string, planId: string) =>
    sessions.updateIn(db, context, sessionId, async row => {
      if (row.diagnosisSource?.workbenchId !== workbenchId || row.plan?.id !== planId) throw missing();
      const prior = row.diagnosisRunId && await tasks.readIn(db, context, kind, row.diagnosisRunId);
      if (prior && (diagnosisRunActive(prior.state) || prior.state === 'succeeded')) return runView(prior);
      if (!options.runtime) throw skillWorkspaceError('OPTIMIZATION_RUNTIME_REQUIRED', 'unsupported-operation',
        'Configure the platform Agent runtime before confirming a diagnosis optimization plan.');
      const input = confirmedDiagnosisPlan(row, planId);
      const id = 'skill-opt-run-' + randomUUID();
      const task = await tasks.enqueueIn(db, context, { id, kind, scopeKey: row.id, key: id,
        fingerprint: planId, input, view: [] });
      row.diagnosisRunId = task.id;
      return runView(task);
    }));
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

  function workspace(input: CallContext): WorkspaceContext {
    if (input.projectId !== options.projectId || !input.principalId ||
        ('workspaceId' in input && input.workspaceId !== options.projectId)) throw missing();
    return { ...input, workspaceId: options.projectId };
  }
  async function linkedSession(context: WorkspaceContext, id: string) {
    const session = await workbench.getSession(context, id);
    if (!session.optSessionId) throw missing();
    return session.optSessionId;
  }
  return {
    importPlan: createDiagnosisCopilot({ ...options, workbenchIdPrefix: workbenchNativeIds.session, insert }),
    async list(input: CallContext, diagnosisId: string) {
      return (await workbench.listSessions(workspace(input), diagnosisId)).map(
        ({ id, title, skillName, workVersion, source, stage, updatedAt, diagnosisId }) =>
          ({ id, title, skillName, workVersion, source, stage, updatedAt, diagnosisId }));
    },
    async readRun(context: WorkspaceContext, id: string) {
      const task = await tasks.read(context, kind, id);
      return task ? runView(task) : undefined;
    },
    async start(input: CallContext, id: string, planId: string) {
      const context = workspace(input);
      return start(context, await linkedSession(context, id), id, planId);
    },
    async cancel(input: CallContext, id: string, runId: string) {
      const context = workspace(input);
      const scope = await linkedSession(context, id);
      const row = await sessions.read(context, scope);
      if (row.diagnosisSource?.workbenchId !== id || row.diagnosisRunId !== runId) throw missing();
      const task = await tasks.cancel(context, kind, runId, scope);
      if (!task) throw missing();
      return runView(task);
    },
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
