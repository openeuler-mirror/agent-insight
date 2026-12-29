import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArtifactDiagnosisPlugin } from '../../../../extensions/diagnosis/analyzers/artifact-diagnosis';
import { triggerDescriptionFile } from '../../../../packages/core/diagnosis/interfaces/artifact-diagnosis';
import { caseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisPluginHost } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { AgentTaskRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
const context = { projectId: 'p', workspaceId: 'w', principalId: 'u', requestId: 'r' };
const source = { kind: 'artifacts', artifact: { id: 'bundle', revision: '1', digest: 'sha256:' + 'a'.repeat(64), sizeBytes: 100 } };
const bundle = { format: 'agent-insight.diagnosis-artifacts', version: 1, task: { input: 'Deliver three records', actualOutput: 'two', referenceOutput: 'three', results: [] },
  files: [{ id: 'output', name: 'answer.json', digest: 'sha256:' + 'b'.repeat(64), mediaType: 'application/json', content: '{"records":[1,2]}', truncated: false }], omitted: [] };

test('artifact analysis submits only exact frozen file quotations and never invents a Trace or Skill baseline', async () => {
  const events: unknown[] = [];
  const host: DiagnosisPluginHost = { async readEvidence(ref) { assert.deepEqual(ref, source); return bundle; }, async publish(event) { events.push(event); } };
  const runtime: AgentTaskRuntime = { key: 'fixture', version: '1', capabilities: () => ({ workspace: false, maximumTimeoutMs: 180000 }), async run(scope, input) {
    assert.equal(scope.principalId, context.principalId);
    assert.equal(input.systemAgent, 'artifact-diagnosis');
    const tool = (name: string) => input.tools!.find(tool => tool.name === name)!;
    const task = await tool('read_context').invoke(scope, {}, { readOnly: false });
    assert.equal((task.output as { executionTraceAvailable: boolean }).executionTraceAvailable, false);
    await assert.rejects(tool('read_artifact').invoke(scope, { artifactId: 'foreign' }, { readOnly: false }));
    const read = await tool('read_artifact').invoke(scope, { artifactId: 'output', offset: 0, limit: 100 }, { readOnly: false });
    assert.equal((read.output as { content: string }).content, bundle.files[0].content);
    const report = { summary: 'Output contains two records.', findings: [{ title: 'One record is missing', analysis: 'The delivered result contains two entries.',
      references: [{ artifactId: 'output', quote: '[1,2]' }], suggestions: ['Verify the output record count.'] }], limitations: ['Execution decisions are unavailable.'] };
    const submit = tool('submit_report');
    await assert.rejects(submit.invoke(scope, { ...report, findings: [{ ...report.findings[0], references: [{ artifactId: 'output', quote: 'fabricated quotation' }] }] }, { readOnly: false }),
      error => (error as { definition?: { code: string } }).definition?.code === 'DIAGNOSIS_ARTIFACT_REPORT_INVALID');
    assert.equal((await submit.invoke(scope, report, { readOnly: false })).completed, true);
    report.findings[0].references[0].quote = 'changed after validation';
    return { text: 'Verified', artifacts: [] };
  } };
  const plugin = createArtifactDiagnosisPlugin({ runtime });
  const result = await plugin.analyze(context, { protocolVersion: 1, evidence: [source], options: {} }, host);
  assert.equal(result.report.renderer, 'generic');
  assert.equal(result.findings.length, 1); assert.equal(result.findings[0].skill, undefined);
  assert.match(result.findings[0].explanation, /answer.json/); assert.match(result.findings[0].explanation, /\[1,2\]/);
  assert.equal(result.report.payload?.executionTraceAvailable, false);
  assert.equal(events.filter(event => (event as { type: string }).type === 'stage').length, 4);
});

test('only a verified wrong routing decision with matching Skill evidence yields a trigger finding', async () => {
  const description = 'Check all orders';
  const skill = { name: 'shipping', version: 2, digest: 'sha256:' + 'c'.repeat(64) };
  const score = { id: 'trigger-result', evaluator: 'preset-skill-trigger', score: 0 };
  const task = { input: 'Cancel my order', actualOutput: 'trigger', referenceOutput: 'skip', results: [score] };
  const snapshot = { experimentId: 'wb-native-exp-test', caseId: 'c', inputHash: 'fixed', interactionCount: 0, ...task, trigger: { description }, skill };
  const frozen = { ...bundle, task, files: [{ ...bundle.files[0], id: triggerDescriptionFile, name: triggerDescriptionFile, content: description }] };
  const plugin = createArtifactDiagnosisPlugin({ runtime: {
    key: 'fixture', version: '1', capabilities: () => ({ workspace: false, maximumTimeoutMs: 180000 }),
    async run(scope, input) {
      await input.tools!.find(tool => tool.name === 'submit_report')!.invoke(scope, {
        summary: 'The scope includes cancellation.', limitations: ['The workflow was not executed.'],
        findings: [{ title: 'Trigger too broad', analysis: 'Any order request matches.',
          references: [{ artifactId: triggerDescriptionFile, quote: description }], suggestions: ['Limit to shipping inquiries.'] }],
      }, { readOnly: false });
      return { text: 'Verified', artifacts: [] };
    },
  } });
  const analyze = (selection: Parameters<typeof caseDiagnosisContext>[0], evidence = frozen) => plugin.analyze(context, {
    protocolVersion: 1, evidence: [source], options: {}, contexts: [caseDiagnosisContext(selection)],
  }, { async readEvidence() { return evidence; }, async publish() {} });
  const result = await analyze(snapshot);
  assert.equal(result.report.payload?.executionTraceAvailable, false);
  assert.deepEqual(result.findings[0].skill, skill);
  assert.equal(result.findings[0].correctionGuidance, 'Limit to shipping inquiries.');
  assert.deepEqual(result.skills, [skill]);
  for (const selection of [{ ...snapshot, skill: undefined }, { ...snapshot, trigger: { description: 'A different version' } },
    { ...snapshot, results: [{ ...score, evaluator: 'text-match' }] }, { ...snapshot, results: [{ ...score, score: 100 }] },
    { ...snapshot, results: [{ ...score, id: 'other' }] }]) {
    assert.equal((await analyze(selection)).findings[0].skill, undefined);
  }
  const correct = { ...task, actualOutput: 'skip' };
  assert.equal((await analyze({ ...snapshot, ...correct }, { ...frozen, task: correct })).findings[0].skill, undefined);
});

test('a runtime without a verified artifact report cannot publish a successful result', async () => {
  const plugin = createArtifactDiagnosisPlugin({ runtime: { key: 'fixture', version: '1', capabilities: () => ({ workspace: false, maximumTimeoutMs: 180000 }), async run() { return { text: 'Unverified answer', artifacts: [] }; } } });
  await assert.rejects(plugin.analyze(context, { protocolVersion: 1, evidence: [source], options: {} }, { async readEvidence() { return bundle; }, async publish() {} }),
    error => (error as { definition?: { code: string } }).definition?.code === 'DIAGNOSIS_ARTIFACT_REPORT_INVALID');
});
