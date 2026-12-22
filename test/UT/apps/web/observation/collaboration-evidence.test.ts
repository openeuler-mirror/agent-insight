import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collaborationEvidenceBody } from '../../../../../apps/web/src/lib/modules/observation/collaboration-evidence';

const root = { id: 'root-user', role: 'user', content: 'root conversation' };
const child = { id: 'child-user', role: 'user', content: 'child conversation' };
const tool = { id: 'tool', kind: 'tool', parentSpanId: 'root' };
const session = {
  executionId: 'fixture-trace',
  interactions: [root, child],
  traceNodes: [
    { id: 'root' }, { id: 'root-user', parentSpanId: 'root' }, tool,
    { id: 'child', parentSpanId: 'tool' }, { id: 'child-user', parentSpanId: 'child' },
  ],
};

test('original collaboration evidence retrieves the selected agent conversation inside a shared trace', () => {
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'execution' }), [root, child]);
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'execution', rootSpanId: 'child' }), [child]);
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'execution', rootSpanId: 'unresolved' }), []);
});

test('relation evidence uses its exact interaction or tool span without falling through to unrelated records', () => {
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'span', spanId: 'child-user' }), child);
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'span', spanId: 'tool' }), tool);
  assert.equal(collaborationEvidenceBody(session, { kind: 'span', spanId: 'unavailable' }), undefined);
  assert.deepEqual(collaborationEvidenceBody(session, { kind: 'interaction', index: 0 }), root);
  assert.equal(collaborationEvidenceBody(session, { kind: 'interaction', index: -1 }), undefined);
});
