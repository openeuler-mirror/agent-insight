import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parseBenchmarkManifest } from '../../../../packages/core/evaluation/application/benchmark-native';

const manifest = {
  id: 'benchmark-orders', name: 'Order receipts', revision: '1', createdAt: '2026-11-29T00:00:00.000Z',
  adapterKey: 'orders', evaluatorKey: 'orders-reference', requiredArtifacts: ['answer.json'],
  cases: [{ id: 'case-1', externalCaseId: 'ORDER-01', input: 'Find the order status.',
    executionPayload: { order: '01' }, evaluationPayload: { expected: 'shipped' } }],
};

test('the native Benchmark manifest validates immutable cases and prevents duplicate or path-bearing artifact names', () => {
  assert.deepEqual(parseBenchmarkManifest(manifest), manifest);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, cases: [...manifest.cases, manifest.cases[0]] }),
    /Invalid Benchmark manifest/);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, requiredArtifacts: ['answer with spaces.json'] }), /Invalid Benchmark manifest/);
  assert.throws(() => parseBenchmarkManifest({ ...manifest, requiredArtifacts: ['../answer.json'] }),
    /Invalid Benchmark manifest/);
});

test('native callback retries one reserved artifact and records missing required files without dispatching a score', async () => {
  const { createHash } = await import('node:crypto');
  const { createNativeBenchmarkCallbacks } = await import('../../../../packages/core/evaluation/application/benchmark-native-callbacks');
  type Records = import('../../../../packages/core/evaluation/application/benchmark-native-records').NativeBenchmarkRecords;
  type NativeCase = import('../../../../packages/core/evaluation/application/benchmark-native-records').NativeBenchmarkCase;
  const runId = 'br-12345678-1234-1234-1234-123456789012';
  const context = { projectId: 'test', workspaceId: 'test', principalId: 'owner', requestId: 'request' };
  const locator = { context, id: runId, experimentId: 'experiment' };
  const row: NativeCase = {
    executionDeadline: Date.now() + 3_000, availableAt: Date.now() + 3_000, executionArtifacts: [], evaluationArtifacts: [],
    result: {
      runStatus: 'running_agent', caseId: 'case-1', externalCaseId: 'ORDER-01', execution: { runId, submissionSource: null, traceId: null },
      primaryMetric: null, outcome: null, summary: null, score: null, nativeMetrics: null,
      submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
    },
  };
  const records = {
    async lookup() { return locator; },
    async getCase() { return row; },
    async changeCase<T>(_locator: typeof locator, change: (row: NativeCase) => T) { return change(row); },
    async getExperiment() { return { manifest }; },
  } as unknown as Records;
  const bytes = Buffer.from('actual result');
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  let writes = 0;
  const service = createNativeBenchmarkCallbacks({ manifest, records, signingKey: 'test-signing-key-unused-outside-local-test',
    artifacts: {
      async put(_context, content) {
        const chunks = [];
        for await (const chunk of content) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), bytes);
        if (writes++ === 0) throw new Error('artifact store interrupted');
        return { projectId: 'test', id: 'stored', revision: '1', digest: sha256, sizeBytes: bytes.length };
      },
      async read() { throw new Error('not requested'); },
      async remove() { throw new Error('not requested'); },
    },
    devices: { async listRegistered() { return []; } },
  });
  const token = service.token('test', 'execution', runId);
  await assert.rejects(() => service.authenticate({ projectId: 'foreign', kind: 'execution', credential: token }),
    /valid Benchmark callback credential/);
  await assert.rejects(() => service.authenticate({ projectId: 'test', kind: 'execution', credential: token, resourceId: 'other' }),
    /scoped to another Benchmark resource/);
  const claimed = await service.authenticate({ projectId: 'test', kind: 'execution', credential: token, resourceId: runId });
  const file = { name: 'wrong-name.txt', mediaType: 'text/plain', bytes, sha256 };
  const corrupt = { ...file, bytes: Buffer.from(bytes) };
  corrupt.bytes[0] ^= 1;
  await assert.rejects(() => service.upload(claimed, corrupt), /artifact content or reference does not match/);
  assert.equal(row.executionArtifacts.length, 0);
  await assert.rejects(() => service.upload(claimed, file), /artifact store interrupted/);
  const [reservation] = row.executionArtifacts;
  assert.equal(reservation.ref, undefined);
  const saved = await service.upload(claimed, file);
  assert.equal(saved.artifactId, reservation.descriptor.artifactId);
  const submitted = { kind: 'execution', status: 'succeeded', artifacts: [{ artifactId: saved.artifactId, name: file.name, sha256 }],
    runFacts: {}, cleanup: {} } as const;
  const completion = { ...submitted, artifacts: [...submitted.artifacts] };
  assert.deepEqual(await service.completeExecution(claimed, completion), { accepted: true, status: 'submission_invalid' });
  assert.equal(row.result.failure?.code, 'BENCHMARK_REQUIRED_ARTIFACT_MISSING');
  assert.deepEqual(await service.completeExecution(claimed, completion), { accepted: true, status: 'submission_invalid' });
  await assert.rejects(() => service.upload(claimed, corrupt), /artifact content or reference does not match/);
  assert.deepEqual(await service.upload(claimed, file), saved);
  assert.equal(writes, 2);
});
