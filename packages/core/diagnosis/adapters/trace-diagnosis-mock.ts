import { createHash, randomUUID } from 'node:crypto';
import type { TraceDiagnosisReport, TraceDiagnosisService, AnalysisMatch, DebugJob, DebugProgress, ImportedDebugDiagnosis, SkillsReview, StartDebugTask } from '../interfaces/execution-diagnosis-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

type TaskKind = 'debug' | 'skills';

interface Task {
  id: string;
  submittedAt: number;
  completeAt: number;
  versionAt: number;
}

interface Scope {
  tasks: Record<TaskKind, Map<string, Task>>;
  submissions: Record<TaskKind, Map<string, { executionId: string; force: boolean; task?: Task }>>;
  lastVersionAt: number;
  matches: Map<string, AnalysisMatch>;
  diagnoses: Map<string, ImportedDebugDiagnosis>;
  imported: Map<string, string>;
}

const mockTraceDiagnosisDiagnosisPrefix = 'mock-trace-diagnosis-';

export const mockTraceDiagnosisRoutes = {
  demoExecution: {
    executionId: 'mock-trace-diagnosis-execution',
    taskId: 'mock-trace-diagnosis-task',
    timestamp: '2026-01-01T00:00:00.000Z',
    platform: 'mock',
    agentName: 'Mock Agent',
    input: 'Demo task for Diagnosis',
    output: 'Task completed',
    status: 'failed',
    toolCallErrorCount: 1,
  },
  acceptsDiagnosisId: (id: string) => id.startsWith(mockTraceDiagnosisDiagnosisPrefix),
} as const;

function debugError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

const digest = (data: string) => createHash('sha256').update(data).digest('hex');
const iso = (value: number) => new Date(value).toISOString();
const correction = 'Check the tool result before declaring the task complete.';
const summary = 'The demo Agent ended the task before checking the tool result.';
const evidence = 'The sample trace contains a tool call but no result check.';

function mockReport(executionId: string, task: Task): TraceDiagnosisReport {
  return {
    executionId, generatedAt: iso(task.versionAt), interactionHash: digest(executionId), modelLabel: 'Mock',
    rootCause: {
      criticalModule: 'reflection', criticalErrorType: 'MISSING_VERIFICATION',
      summary, evidence, correctionGuidance: correction,
    },
    findings: [{
      id: 'missing-verification', severity: 'medium', summary, evidence, correctionGuidance: correction, confidence: 0.9,
      supplementalEvidence: [{
        summary: 'The demo tool returned a warning.', severity: 'medium', facts: ['No verification step was recorded.'],
        mechanism: 'The final answer was emitted immediately after the tool call.',
        faultChain: ['Tool warning', 'Missing result check', 'Unverified answer'],
        anchors: [{ traceStepIndex: 1, traceNodeLabel: 'tool-call' }],
        correctionGuidance: correction, confidence: 0.9, details: { simulated: true },
      }],
    }],
    issues: [{
      id: 'missing-result-check', module: 'reflection', step: 1, errorType: 'MISSING_VERIFICATION',
      severity: 'medium', evidence, reasoning: 'The workflow requires a result check before reporting success.',
    }],
    phase1Grid: [{
      step: 1, module: 'reflection', errorDetected: true, errorType: 'MISSING_VERIFICATION',
      evidence, reasoning: 'The expected result check is absent.',
    }],
    stepRecords: [{
      step: 1, title: 'Verify tool result', inputContext: 'Demo task input', agentOutput: 'Task completed',
      environmentResponse: 'Tool returned a warning',
    }],
    stats: { stepCount: 1, candidateWindowCount: 1, issueCount: 1, llmCallCount: 0, durationMs: task.completeAt - task.submittedAt },
  };
}

function mockSkills(task: Task): SkillsReview {
  return {
    status: 'done', generatedAt: iso(task.versionAt), reasonText: 'Simulated review of demo Skill steps.',
    keyActionResults: [{
      actionId: 'verify-result', actionContent: 'Verify the result of the tool call',
      coverage: 'missing', severity: 'medium', traceComparisonAnalysis: evidence, skillImprovementSuggestion: correction,
    }],
    skillSuggestions: [{
      category: 'verification', severity: 'medium', summary, evidence, improvementSuggestion: correction,
    }],
  };
}

export function createTraceDiagnosisMock({ now = Date.now, pendingMs = 400, runningMs = 900 } = {}): TraceDiagnosisService {
  const owners = new Map<string, Scope>();

  function scope(context: WorkspaceContext): Scope {
    const owner = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let state = owners.get(owner);
    if (!state) {
      state = {
        tasks: { debug: new Map(), skills: new Map() },
        submissions: { debug: new Map(), skills: new Map() },
        matches: new Map(), diagnoses: new Map(), imported: new Map(), lastVersionAt: -1,
      };
      owners.set(owner, state);
    }
    return state;
  }

  function taskState(task: Task): { row: DebugJob; progress: DebugProgress } {
    const currentTime = now();
    const start = task.submittedAt + pendingMs;
    const events: DebugProgress['events'][number][] = [{
      seq: 1, at: iso(task.submittedAt), title: 'Accepted', summary: 'Mock task accepted.', state: 'pending',
    }];
    if (currentTime >= start) events.push({
      seq: 2, at: iso(start), title: 'Running', summary: 'Generating sample findings.', state: 'running', module: 'reflection',
    });
    if (currentTime >= task.completeAt) events.push({
      seq: 3, at: iso(task.completeAt), title: 'Completed', summary: 'Sample results are ready.', state: 'done',
    });
    const status = currentTime >= task.completeAt ? 'done' : currentTime >= start ? 'running' : 'pending';
    const ranAt = status === 'pending' ? undefined : iso(status === 'running' ? start : task.completeAt);
    return { row: { id: task.id, status, ranAt }, progress: { runId: task.id, events } };
  }

  function submit(state: Scope, kind: TaskKind, executionId: string, input: StartDebugTask) {
    const tasks = state.tasks[kind];
    const keys = state.submissions[kind];
    const current = tasks.get(executionId);
    const duplicate = keys.get(input.key);
    if (duplicate) {
      if (duplicate.executionId !== executionId || duplicate.force !== input.force || !duplicate.task) {
        throw debugError('TRACE_DIAGNOSIS_IDEMPOTENCY_CONFLICT', 'conflict', 'This idempotency key belongs to a different or superseded submission.');
      }
      return { task: duplicate.task, cached: now() >= duplicate.task.completeAt };
    }
    const cached = Boolean(current && now() >= current.completeAt && !input.force);
    if (current && (now() < current.completeAt || cached)) {
      keys.set(input.key, { executionId, force: input.force, task: current });
      return { task: current, cached };
    }
    const submittedAt = now();
    const completeAt = submittedAt + pendingMs + runningMs;
    const versionAt = Math.max(completeAt, state.lastVersionAt + 1);
    state.lastVersionAt = versionAt;
    const task = { id: randomUUID(), submittedAt, completeAt, versionAt };
    tasks.set(executionId, task);
    keys.set(input.key, { executionId, force: input.force, task });
    return { task, cached: false };
  }

  function debugResult(executionId: string, task: Task) {
    const status = taskState(task);
    return { ...status, report: status.row.status === 'done' ? mockReport(executionId, task) : null };
  }

  function skillsResult(task: Task) {
    const status = taskState(task);
    return { ...status, skillsAnalysis: status.row.status === 'done' ? mockSkills(task) : null };
  }

  return {
    async getDebug(context, executionId) {
      const task = scope(context).tasks.debug.get(executionId);
      return task ? debugResult(executionId, task) : { row: null, report: null };
    },
    async submitDebug(context, executionId, input) {
      const { task, cached } = submit(scope(context), 'debug', executionId, input);
      return { ...debugResult(executionId, task), cached };
    },
    async deleteDebug(context, executionId) {
      const state = scope(context);
      const jobs = state.tasks.debug;
      const current = jobs.get(executionId);
      if (current && now() < current.completeAt) {
        throw debugError('TRACE_DIAGNOSIS_TASK_ACTIVE', 'conflict', 'Wait for the debug task to finish before deleting its report.');
      }
      if (!jobs.delete(executionId)) return;
      for (const submission of state.submissions.debug.values()) {
        if (submission.executionId === executionId) submission.task = undefined;
      }
    },
    async getSkills(context, executionId) {
      const task = scope(context).tasks.skills.get(executionId);
      return task ? skillsResult(task) : { row: null, skillsAnalysis: null };
    },
    async submitSkills(context, executionId, input) {
      const { task, cached } = submit(scope(context), 'skills', executionId, input);
      return { ...skillsResult(task), cached };
    },
    async getAnalysisMatch(context, executionId) {
      return scope(context).matches.get(executionId) ?? { analyzed: false };
    },
    async runAnalysisMatch(context, executionId, mode) {
      const dynamicMermaid = 'flowchart LR\n  Request --> Tool --> Complete';
      const dynamic = {
        analyzed: true, mode, interactionCount: 3, currentInteractionCount: 3, hasUpdate: false, matchedAt: iso(now()),
        analysisText: 'Simulated workflow analysis.', extractedSteps: 'Request → tool call → completion', dynamicMermaid,
        flowJson: JSON.stringify({ steps: ['request', 'tool-call', 'completion'] }),
      } as const;
      const result: AnalysisMatch = mode === 'compare' ? {
        ...dynamic, usedSkillName: 'mock-verification-skill', usedSkillVersion: 1,
        staticMermaid: 'flowchart LR\n  Request --> Tool --> Verify --> Complete',
        match: { matched: 3, missing: ['verify-result'] },
        attribution: { reason: 'MISSING_VERIFICATION' },
      } : dynamic;
      scope(context).matches.set(executionId, result);
      return result;
    },
    async importReport(context, executionId, generatedAt) {
      const state = scope(context);
      const task = state.tasks.debug.get(executionId);
      if (!task) throw debugError('TRACE_DIAGNOSIS_REPORT_NOT_FOUND', 'not-found', 'The requested debug report was not found.');
      const { report, progress } = debugResult(executionId, task);
      if (report?.generatedAt !== generatedAt) {
        throw debugError('TRACE_DIAGNOSIS_REPORT_VERSION_CONFLICT', 'conflict', 'The requested report version is unavailable. Refresh the report and try again.');
      }
      const key = JSON.stringify([executionId, generatedAt]);
      const existing = state.imported.get(key);
      if (existing) return { runId: existing };
      const runId = mockTraceDiagnosisDiagnosisPrefix + randomUUID();
      const artifact = { id: 'mock-report-' + task.id, revision: generatedAt, digest: 'sha256:' + digest(JSON.stringify(report)) };
      const evidence = [{ artifact }];
      state.diagnoses.set(runId, {
        id: runId, state: 'completed', analyzer: { key: 'trace-diagnosis-mock', version: '1' }, report: artifact, evidence,
        debugReport: report, debugProgress: progress ?? undefined,
        findings: report.findings.map(finding => ({
          code: finding.id, explanation: finding.summary + ' ' + finding.correctionGuidance, evidence,
        })),
      });
      state.imported.set(key, runId);
      return { runId };
    },
    async getImportedDiagnosis(context, runId) {
      const diagnosis = scope(context).diagnoses.get(runId);
      if (!diagnosis) throw debugError('TRACE_DIAGNOSIS_DIAGNOSIS_NOT_FOUND', 'not-found', 'The imported diagnosis was not found.');
      return diagnosis;
    },
  };
}
