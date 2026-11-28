import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import type { DatasetDraft } from '../../../../packages/core/evaluation/dataset-service';
import type { DatasetPersistence } from '../../../../packages/core/evaluation/application/datasets';

function errorCode(code: string) {
  return (error: unknown) => {
    assert.equal((error as { definition: { code: string } }).definition.code, code);
    return true;
  };
}

const context: WorkspaceContext = {
  principalId: 'tester', projectId: 'evaluation', workspaceId: 'evaluation', requestId: 'test',
};

function storage(): DatasetPersistence {
  return {
    list: async () => [],
    get: async () => undefined,
    create: async (_context, input) => ({
      ...input.document, id: input.id, revision: '1', digest: input.digest,
      createdAt: input.timestamp, updatedAt: input.timestamp, caseCount: input.document.cases.length,
    }),
    replace: async () => { throw new Error('not expected'); },
  };
}

test('manual datasets preserve typed fields and normalize name and tags', async () => {
  const datasets = createDatasetService(storage());
  const result = await datasets.create(context, {
    name: '  Tools  ', tags: [' tool ', 'tool'], fields: [{ key: 'safe', label: 'Safe', type: 'boolean' }],
    cases: [{ id: 'case-1', input: 'query', expectedOutput: 'answer', values: { safe: true } }],
  }, 'create-tools');
  assert.equal(result.name, 'Tools');
  assert.equal(result.datasetKind, 'ideal_output');
  assert.deepEqual(result.tags, ['tool']);
  assert.equal(result.cases[0].values.safe, true);
  assert.match(result.digest, /^sha256:[0-9a-f]{64}$/u);
});

test('validation rejects custom values with wrong type and unsupported specialized imports', async () => {
  const datasets = createDatasetService(storage());
  await assert.rejects(datasets.create(context, {
    name: 'Tools', fields: [{ key: 'safe', label: 'Safe', type: 'boolean' }],
    cases: [{ id: 'case-1', input: 'query', expectedOutput: 'answer', values: { safe: 'yes' } }],
  }, 'wrong'), errorCode('DATASET_INVALID_CASE'));
  await assert.rejects(datasets.create(context, { name: 'SWE', datasetKind: 'benchmark' } as unknown as DatasetDraft, 'specialized'), errorCode('DATASET_KIND_UNSUPPORTED'));
});

test('detail resolves workspace-scoped immutable revisions and reports missing IDs', async () => {
  const base = storage();
  const datasets = createDatasetService({
    ...base,
    async get(scope, id, revision) {
      assert.equal(scope.workspaceId, context.workspaceId);
      assert.equal(id, 'dda7b484-a0e0-4682-9bc7-f78d75f082cf');
      assert.equal(revision, '1');
      return undefined;
    },
  });
  await assert.rejects(datasets.get(context, 'dda7b484-a0e0-4682-9bc7-f78d75f082cf', '1'), errorCode('DATASET_NOT_FOUND'));
});
