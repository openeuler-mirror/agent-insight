import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDebugEvidence, makeAgentDebugReport, parseModelFindings } from '../../../../packages/core/diagnosis/application/agent-debug-evidence';
import type { ObservationSpan, ObservationTraceDetail } from '../../../../packages/core/observation/trace-service';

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

test('model hypotheses must refer to an archived span and cannot invent evidence', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const unsupported = { spanId: 'f1'.repeat(8), summary: 'unlikely', guidance: 'check the caller', severity: 'high' };
  assert.throws(() => parseModelFindings(JSON.stringify({ findings: [unsupported] }), evidence), /invalid or ungrounded/);
  const findings = parseModelFindings(JSON.stringify({ findings: [{ ...unsupported, spanId: tool }] }), evidence);
  assert.match(findings[0].evidence, /database timeout/);
  assert.equal(findings[0].supplementalEvidence?.[0].anchors[0].spanId, tool);
});
