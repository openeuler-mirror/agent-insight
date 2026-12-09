import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { findDebugEvidence, makeAgentDebugReport, parseModelFindings, parseSkillReview } from '../../../../packages/core/diagnosis/application/agent-debug-evidence';
import { createNativeAgentDebug } from '../../../../packages/core/diagnosis/application/native-agent-debug';
import { createCaseDiagnosisJobs } from '../../../../packages/core/diagnosis/application/case-diagnosis-jobs';
import type {
  AgentDebugRecords, StoredNativeDebugJob,
} from '../../../../packages/core/diagnosis/interfaces/internal/agent-debug-records';
import type { CaseDiagnosisSnapshot } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-service';
import type { CaseDiagnosisRecords } from '../../../../packages/core/diagnosis/interfaces/internal/case-diagnosis-records';
import type { ObservationSpan, ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

const traceId = 'a9'.repeat(16);
const root = 'a1'.repeat(8);
const tool = 'a2'.repeat(8);
const child = 'a3'.repeat(8);
const span = (spanId: string, name: string, start: string, parentSpanId?: string, attributes = {}): ObservationSpan => ({
  traceId, spanId, name, startTimeUnixNano: start, endTimeUnixNano: String(Number(start) + 5), parentSpanId, attributes,
});
const trace = {
  traceId, rootSpanId: root, revision: 'r1', indexing: false,
  spans: [span(tool, 'lookup', '20', root, { kind: 'tool', 'otel.status_code': 'ERROR', output: 'database timeout' }),
    span(root, 'checkout', '10', undefined, { kind: 'agent', query: 'Check order' }),
    span(child, 'sub-agent', '30', root, { kind: 'agent', 'skill.name': 'status', 'skill.version': 3 })],
} as ObservationTraceDetail;

test('produces findings and timeline anchors from actual indexed execution evidence', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const report = makeAgentDebugReport(evidence, new Date(0).toISOString(), 17);
  assert.deepEqual(report.stepRecords?.map(record => record.spanId), [root, tool, child]);
  assert.equal(report.stepRecords?.[1].environmentResponse, 'database timeout');
  assert.equal(report.issues[0].spanId, tool);
  assert.equal(report.issues[0].errorType, 'TOOL_EXECUTION_ERROR');
  assert.equal(report.stats.llmCallCount, 0);
  assert.equal(report.stats.stepCount, 3);
  assert.equal(report.findings[0]?.supplementalEvidence?.[0].anchors[0].spanId, tool);
  const childEvidence = findDebugEvidence(trace, traceId + ':' + child, [], executionProjection);
  assert.deepEqual(childEvidence.steps.map(step => step.spanId), [child]);
  assert.deepEqual(childEvidence.skill, { name: 'status', version: 3 });
  assert.throws(() => findDebugEvidence(trace, traceId + ':' + tool, [], executionProjection), /Execution not found/);
});

test('an ambiguous native subagent cannot derive a formal Skill from one tool span', () => {
  const native = { ...trace, spans: [
    span(root, 'main', '10', undefined, { kind: 'agent' }),
    span(child, 'subagent', '20', root, { kind: 'agent', 'agent_insight.skill.binding_unverified': true }),
    span(tool, 'skill', '30', child, { kind: 'tool', 'skill.name': 'status', 'skill.version': 3,
      'agent_insight.skill.content_sha256': 'a'.repeat(64) }),
  ] };
  const observed = findDebugEvidence(native, traceId + ':' + child, [], executionProjection);
  assert.equal(observed.skill, undefined);
});

test('model hypotheses must refer to an archived span and cannot invent evidence', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const unsupported = { spanId: 'f1'.repeat(8), summary: 'unlikely', guidance: 'check the caller', severity: 'high' };
  assert.throws(() => parseModelFindings(JSON.stringify({ findings: [unsupported] }), evidence), /invalid or ungrounded/);
  const findings = parseModelFindings(JSON.stringify({ findings: [{ ...unsupported, spanId: tool }] }), evidence);
  assert.match(findings[0].evidence, /database timeout/);
  assert.equal(findings[0].supplementalEvidence?.[0].anchors[0].spanId, tool);
});

test('Skill review keeps its summary and derives improvement evidence from the reviewed steps', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const at = new Date(0).toISOString();
  const steps = [
    { actionContent: 'Check order status', coverage: 'partial', spanId: tool, guidance: 'Handle the lookup timeout.' },
    { actionContent: 'Confirm the order state before replying', coverage: 'missing', guidance: 'Add a confirmation step.' },
  ];
  const suggestion = {
    category: 'Failure handling', severity: 'high', summary: 'Incomplete order lookup',
    improvementSuggestion: 'Require confirmation after retrying the lookup.', steps: [1, 2],
  };
  const report = { summary: 'The lookup ran without confirming the order state.', steps, suggestions: [suggestion] };
  const result = parseSkillReview(JSON.stringify(report), evidence, at);
  assert.equal(result.reasonText, report.summary);
  assert.deepEqual(result.skillSuggestions, [{
    category: suggestion.category, severity: suggestion.severity, summary: suggestion.summary,
    improvementSuggestion: suggestion.improvementSuggestion,
    evidence: 'Check order status — lookup (' + tool + ')\nConfirm the order state before replying — No matching step was identified in the selected evidence.',
  }]);
  assert.throws(() => parseSkillReview(JSON.stringify({ ...report, suggestions: [{ ...suggestion, steps: [3] }] }), evidence, at),
    /invalid or ungrounded/);
  assert.deepEqual(parseSkillReview(JSON.stringify(steps), evidence, at).skillSuggestions, []);
});

test('Agent Debug verifies an attested SKILL.md before binding the archived run or starting Skills review', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const content = '---\nname: checkout\nversion: 4\n---\n\nCheck the order.\n';
  const contentHash = createHash('sha256').update(content).digest('hex');
  let recordedHash: string | undefined = contentHash;
  let catalogContent = content + 'Changed locally.';
  const jobs: StoredNativeDebugJob[] = [];
  const methods = {
    async previouslySubmitted() { return undefined; },
    async submit(_context, kind, input) {
      const job = { id: `job-${jobs.length + 1}`, kind, status: 'queued', input: input.input } as StoredNativeDebugJob;
      jobs.push(job);
      return job;
    },
  } satisfies Pick<AgentDebugRecords, 'previouslySubmitted' | 'submit'>;
  const archived = { projectId: 'p', id: 'trace-archive', revision: '1', digest: 'sha256:fixture', sizeBytes: 1 };
  const catalogDigest = 'sha256:' + 'a'.repeat(64);
  const service = createNativeAgentDebug({ records: methods as AgentDebugRecords, executionProjection,
    observation: {
      async getTraceDetail() { return { ...trace, spans: trace.spans.map(item => item.spanId === root ? { ...item, attributes: {
        ...item.attributes, 'skill.name': 'checkout', 'skill.version': 4,
        ...(recordedHash && { 'agent_insight.skill.content_sha256': recordedHash }),
      } } : item) }; },
      async freeze() { return { traceId, revision: trace.revision, artifact: archived }; },
    } as Parameters<typeof createNativeAgentDebug>[0]['observation'],
    archive: { async reliability() { return { faults: [] }; } } as Parameters<typeof createNativeAgentDebug>[0]['archive'],
    artifacts: {} as Parameters<typeof createNativeAgentDebug>[0]['artifacts'],
    async readSkill(_context, name, version) {
      assert.equal(name, 'checkout');
      assert.equal(version, 4);
      return { content: catalogContent };
    },
    async readSkillDigest(_context, _name, _version, expectedHash) {
      return createHash('sha256').update(catalogContent).digest('hex') === expectedHash ? catalogDigest : undefined;
    },
    reportError(failure) { throw failure; },
  });
  const options = { force: false, key: 'skill-proof' };
  await assert.rejects(service.submitSkills(context, traceId, options), error =>
    (error as { definition?: { code?: string } }).definition?.code === 'AGENT_DEBUG_SKILL_CONTENT_MISMATCH');
  await service.submitDebug(context, traceId, options);
  assert.equal((jobs[0].input as { evidence: { skill?: unknown } }).evidence.skill, undefined);
  catalogContent = content;
  await service.submitSkills(context, traceId, options);
  assert.equal((jobs[1].input as { skillContent?: string }).skillContent, content);
  await service.submitDebug(context, traceId, options);
  assert.deepEqual((jobs[2].input as { evidence: { skill: unknown } }).evidence.skill, { name: 'checkout', version: 4, digest: catalogDigest });
  recordedHash = undefined;
  await service.submitSkills(context, traceId, options);
  assert.equal((jobs[3].input as { skillContent?: string }).skillContent, content);
});


test('Case diagnosis retains the real time of a stage across progress and report reads', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const snapshot = { experimentId: 'experiment', caseId: 'case', inputHash: 'pinned',
    input: 'question', actualOutput: 'answer', referenceOutput: 'answer', interactionCount: 0, results: [] } satisfies CaseDiagnosisSnapshot;
  const job: StoredNativeDebugJob = {
    id: 'case-diagnosis-run-1', ownerId: 'owner', subjectId: 'subject', kind: 'case-diagnosis', status: 'running',
    requestId: 'r', leaseToken: 'lease', createdAt: '2026-01-01T00:00:00.000Z', startedAt: undefined, finishedAt: undefined,
    input: { diagnosis: { evidence: [] }, snapshot }, result: undefined, error: undefined,
  };
  const saved = {
    async claim() { return job; },
    async job() { return job; },
    async progress(_context, _job, result) { job.result = result; return true; },
    async settle(_context, _job, result) { job.result = result; job.status = 'done'; return true; },
  } satisfies Pick<AgentDebugRecords, 'claim' | 'job' | 'progress' | 'settle'>;
  let during: Awaited<ReturnType<ReturnType<typeof createCaseDiagnosisJobs>['getRun']>> | undefined;
  const jobs = createCaseDiagnosisJobs(saved as AgentDebugRecords, {} as CaseDiagnosisRecords,
    async (_context, id, _input, _snapshot, update) => {
      await update('evaluation', 'running');
      during = await jobs.getRun(context, job.id);
      await update('evaluation', 'completed');
      return { id, state: 'completed' };
    }, failure => { throw failure; });
  assert.equal(await jobs.workOnce(context), true);
  const completed = await jobs.getRun(context, job.id);
  assert.equal(during?.createdAt, job.createdAt);
  const runningStage = during?.progress?.[0];
  const finishedStage = completed.progress?.[0];
  assert.equal(runningStage?.state, 'running');
  assert.equal(finishedStage?.state, 'completed');
  assert.ok(runningStage?.updatedAt && finishedStage?.updatedAt);
  assert.ok(Date.parse(finishedStage.updatedAt) >= Date.parse(runningStage.updatedAt));
  assert.equal(completed.createdAt, job.createdAt);
});


test('Agent Debug saves anchored model progress before archiving and resumes it without another model call', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const first = new AbortController();
  const job: StoredNativeDebugJob = {
    id: 'diagnosis-1', ownerId: 'owner', subjectId: traceId, kind: 'debug', status: 'running',
    requestId: 'r', leaseToken: 'lease', createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z', finishedAt: undefined,
    input: { evidence: findDebugEvidence(trace, traceId, [], executionProjection) }, result: undefined, error: undefined,
  };
  const saved = {
    async claim() { return job; },
    async latest() { return job; },
    async progress(_context, _job, result) { job.result = result; return true; },
    async settle(_context, _job, result) { job.result = result; job.status = 'done'; return true; },
  } satisfies Pick<AgentDebugRecords, 'claim' | 'latest' | 'progress' | 'settle'>;
  let completions = 0;
  let beforeArchive: Awaited<ReturnType<ReturnType<typeof createNativeAgentDebug>['getDebug']>> | undefined;
  const diagnosis = createNativeAgentDebug({
    records: saved as AgentDebugRecords, executionProjection,
    observation: {} as Parameters<typeof createNativeAgentDebug>[0]['observation'],
    archive: {} as Parameters<typeof createNativeAgentDebug>[0]['archive'],
    artifacts: {
      async put() {
        beforeArchive ??= await diagnosis.getDebug(context, traceId);
        first.abort();
        return { projectId: 'p', id: 'archive', revision: '1', digest: 'sha256:fixture', sizeBytes: 1 };
      },
      async read() { throw Error('Unexpected artifact read'); },
      async remove() {},
    },
    async readSkill() { throw Error('Unexpected Skill read'); },
    async complete() {
      completions++;
      return { text: JSON.stringify({ findings: [{ spanId: tool, summary: 'Check the lookup timeout.', guidance: 'Confirm database health.', severity: 'high' }] }) };
    },
    reportError(failure) { throw failure; },
  });
  assert.equal(await diagnosis.workOnce({ ...context, signal: first.signal }), true);
  assert.equal(beforeArchive?.report, null);
  const result = beforeArchive?.progress?.events.find(event => event.kind === 'analysis');
  assert.equal(result?.summary, 'Check the lookup timeout.');
  assert.equal(result?.refs?.[0].spanId, tool);
  assert.equal(await diagnosis.workOnce(context), true);
  assert.equal(completions, 1);
  const completed = await diagnosis.getDebug(context, traceId);
  assert.ok(completed.report);
  assert.deepEqual(completed.progress, beforeArchive?.progress);
});
