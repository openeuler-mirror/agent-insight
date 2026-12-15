import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { diagnosisError } from '../validation/diagnosis-input';
import { diagnosisHistorySummaryLimit, summarizeDiagnosisSession } from '../application/conversation-summary';
import type {
  DiagnosisAnalyzerRef, DiagnosisAnswer, DiagnosisConversation, DiagnosisInput, DiagnosisRun, DiagnosisSession,
  ScopedDiagnosisService,
} from '../interfaces/diagnosis-service';

const runPrefix = 'mock-diagnosis-run-';
const analyzerDefault: DiagnosisAnalyzerRef = { key: 'mock-trace-analysis', version: '1' };
const iso = (time: number) => new Date(time).toISOString();

interface MockRun {
  readonly id: string;
  readonly input: DiagnosisInput;
  readonly queuedAt: number;
}

interface MockConversation {
  session: DiagnosisSession;
  readonly messages: DiagnosisConversation['messages'][number][];
  readonly replies: Map<string, { fingerprint: string; answer: DiagnosisAnswer }>;
}

interface Scope {
  readonly runs: Map<string, MockRun>;
  readonly operations: Map<string, { fingerprint: string; id: string }>;
  conversation?: MockConversation;
  readonly newConversations: Map<string, MockConversation>;
}

function conflict() {
  return diagnosisError('DIAGNOSIS_IDEMPOTENCY_CONFLICT', 'conflict', 'This request key is already used for different input.');
}

function missingRun() {
  return diagnosisError('DIAGNOSIS_RUN_NOT_FOUND', 'not-found', 'The diagnosis run does not exist or is not visible.');
}

function capacity() {
  return diagnosisError('DIAGNOSIS_MOCK_CAPACITY', 'capacity', 'The diagnosis Mock has reached its retained data limit.');
}

export function createDiagnosisMock({
  executionId, spanIds = [], now = Date.now, delayMs = 1200,
}: { executionId: string; spanIds?: readonly string[]; now?: () => number; delayMs?: number }): ScopedDiagnosisService {
  if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw new Error('Invalid diagnosis Mock delay.');
  const scopes = new Map<string, Scope>();
  const availableSpans = new Set(spanIds);
  const keyOf = (context: WorkspaceContext) => JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
  const matchesExecutionId = (id: string) => id === executionId;

  function requireExecution(id: string) {
    if (!matchesExecutionId(id)) throw diagnosisError('DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'The execution does not exist or is not visible.');
  }

  function writableScope(context: WorkspaceContext) {
    const key = keyOf(context);
    let scope = scopes.get(key);
    if (!scope) {
      if (scopes.size >= 32) throw capacity();
      scope = { runs: new Map(), operations: new Map(), newConversations: new Map() };
      scopes.set(key, scope);
    }
    return scope;
  }

  function createConversation(): MockConversation {
    const createdAt = iso(now());
    const session = { id: 'mock-diagnosis-session-' + randomUUID(), executionId, createdAt, updatedAt: createdAt };
    return { session, messages: [], replies: new Map() };
  }

  function ensureConversation(scope: Scope): MockConversation {
    return scope.conversation ??= createConversation();
  }

  function selectedConversation(scope: Scope | undefined, sessionId?: string) {
    if (sessionId === undefined || scope?.conversation?.session.id === sessionId) return scope?.conversation;
    const item = [...scope?.newConversations.values() ?? []].find(item => item.session.id === sessionId);
    if (item) return item;
    throw diagnosisError('DIAGNOSIS_SESSION_NOT_FOUND', 'not-found', 'The diagnosis session does not belong to this execution.');
  }

  function readRun(run: MockRun): DiagnosisRun {
    const { id, input, queuedAt } = run;
    const result = { id, analyzer: input.analyzer ?? analyzerDefault, evidence: input.evidence };
    const elapsed = now() - queuedAt;
    if (elapsed < delayMs) return { ...result, state: elapsed < delayMs / 3 ? 'queued' : 'running' };
    const findings = [{
      code: 'MOCK_DIAGNOSIS_FINDING',
      explanation: 'Simulated finding: verify the recorded tool result before declaring the task complete.',
      evidence: input.evidence,
    }];
    const digest = createHash('sha256').update(JSON.stringify(findings)).digest('hex');
    return { ...result, state: 'completed', findings, report: { id: id + '-report', revision: '1', digest: 'sha256:' + digest } };
  }

  return {
    matchesRunId(id) { return id.startsWith(runPrefix); },
    matchesExecutionId,
    async startRun(context, input, key) {
      const scope = writableScope(context);
      const fingerprint = JSON.stringify(input);
      const prior = scope.operations.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw conflict();
        return { id: prior.id };
      }
      if (scope.runs.size >= 64) throw capacity();
      const id = runPrefix + randomUUID();
      scope.runs.set(id, { id, input: structuredClone(input), queuedAt: now() });
      scope.operations.set(key, { fingerprint, id });
      return { id };
    },
    async getRun(context, runId) {
      const run = scopes.get(keyOf(context))?.runs.get(runId);
      if (!run) throw missingRun();
      return structuredClone(readRun(run));
    },
    async getConversation(context, id, selection) {
      requireExecution(id);
      const scope = scopes.get(keyOf(context));
      const registered = [...scope?.newConversations.values() ?? []].reverse();
      const conversation = selectedConversation(scope, selection?.sessionId ?? (selection?.includeHistory ? registered[0]?.session.id : undefined));
      const result = { session: conversation?.session ?? null, messages: conversation?.messages ?? [] };
      if (!selection?.includeHistory) return structuredClone(result);
      const list = [...registered, ...(scope?.conversation ? [scope.conversation] : [])];
      const recent = new Set(list.filter(item => item !== conversation).slice(0, diagnosisHistorySummaryLimit));
      return structuredClone({ ...result, sessions: list.map(item =>
        selection.includeSummaries && (item === conversation || recent.has(item))
          ? summarizeDiagnosisSession(item.session, item.messages) : item.session) });
    },
    async ensureSession(context, id) {
      requireExecution(id);
      return { ...ensureConversation(writableScope(context)).session };
    },
    async createSession(context, id, key) {
      requireExecution(id);
      const scope = writableScope(context);
      const previous = scope.newConversations.get(key);
      if (previous) return { ...previous.session };
      if (scope.newConversations.size >= 64) throw capacity();
      const conversation = createConversation();
      scope.newConversations.set(key, conversation);
      return { ...conversation.session };
    },
    async ask(context, question, key) {
      requireExecution(question.executionId);
      const existing = selectedConversation(scopes.get(keyOf(context)), question.sessionId);
      if (question.spanIds?.some(id => !availableSpans.has(id))) {
        throw diagnosisError('DIAGNOSIS_SPAN_NOT_FOUND', 'not-found', 'A referenced Span does not belong to this execution.');
      }
      const conversation = existing ?? ensureConversation(writableScope(context));
      const fingerprint = JSON.stringify([question.sessionId ?? null, question.message, question.spanIds ?? []]);
      const prior = conversation.replies.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw conflict();
        return structuredClone(prior.answer);
      }
      if (conversation.replies.size >= 64) throw capacity();
      const timestamp = iso(now());
      const chunks = ['Simulated diagnosis: inspect the tool result recorded in this execution. ',
        'Verify its output before marking the task complete.'];
      conversation.messages.push({ id: randomUUID(), role: 'user', content: question.message, createdAt: timestamp,
        ...(question.spanIds?.length && { spanIds: [...question.spanIds] }) },
        { id: randomUUID(), role: 'assistant', content: chunks.join(''), createdAt: timestamp });
      conversation.session = { ...conversation.session, updatedAt: timestamp };
      const answer = { sessionId: conversation.session.id, chunks };
      conversation.replies.set(key, { fingerprint, answer });
      return structuredClone(answer);
    },
  };
}
