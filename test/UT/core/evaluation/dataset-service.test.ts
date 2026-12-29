import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import { parseDatasetJsonl } from '../../../../packages/core/evaluation/validation/dataset-jsonl';
import type { DatasetDraft } from '../../../../packages/core/evaluation/interfaces/dataset-service';
import type { DatasetPersistence } from '../../../../packages/core/evaluation/interfaces/internal/dataset-persistence';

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
    remove: async () => false,
  };
}

test('multi-turn JSONL requires a string type name for expected fields', () => {
  const source = (type: unknown) => [
    JSON.stringify({ type: 'dataset', schemaVersion: 1, name: 'Answers' }),
    JSON.stringify({ type: 'case', turns: [
      { input: 'Start' },
      { input: 'Answer', expectation: { fields: [{ path: 'answer', type }] } },
    ] }),
  ].join('\n');
  assert.doesNotThrow(() => parseDatasetJsonl(source('string')));
  assert.doesNotThrow(() => parseDatasetJsonl(source('array')));
  assert.throws(() => parseDatasetJsonl(source(['string'])), errorCode('DATASET_JSONL_INVALID'));
});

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

test('ordinary and trajectory datasets preserve cases containing only a reference output', async () => {
  const datasets = createDatasetService(storage());
  for (const datasetKind of ['ideal_output', 'trajectory'] as const) {
    const result = await datasets.create(context, {
      name: 'Reference cases', datasetKind, cases: [{ id: 'case-1', input: '', expectedOutput: 'answer' }],
    }, 'output-only-' + datasetKind);
    assert.equal(result.cases[0].input, '');
    assert.equal(result.cases[0].expectedOutput, 'answer');
  }
  await assert.rejects(datasets.create(context, {
    name: 'Blank case', cases: [{ input: '', expectedOutput: ' ' }],
  }, 'blank-case'), errorCode('DATASET_INVALID_CASE'));
});

test('validation rejects custom values with wrong type and unsupported specialized imports', async () => {
  const datasets = createDatasetService(storage());
  await assert.rejects(datasets.create(context, {
    name: 'Tools', fields: [{ key: 'safe', label: 'Safe', type: 'boolean' }],
    cases: [{ id: 'case-1', input: 'query', expectedOutput: 'answer', values: { safe: 'yes' } }],
  }, 'wrong'), errorCode('DATASET_INVALID_CASE'));
  await assert.rejects(datasets.create(context, { name: 'SWE', datasetKind: 'benchmark' } as unknown as DatasetDraft, 'specialized'), errorCode('DATASET_KIND_UNSUPPORTED'));
});

const reliabilityDataset = {
  name: 'Reliability cases',
  datasetKind: 'reliability' as const,
  cases: [{ id: 'delay', input: 'Read order status', values: { fault_injection_type: 'delay', submode: 'slow', delayMs: 100 } }],
};

test('reliability cases use the fault catalog and keep their normalized values', async () => {
  let registryReads = 0;
  const datasets = createDatasetService(storage(), {
    async listFaultModes(scope) {
      assert.equal(scope, context);
      registryReads++;
      return [{
        id: 'delay', name: 'Delay', description: '', supportedPlatforms: ['opencode'],
        submodes: [{ id: 'slow', name: 'Slow', description: '' }],
        parameters: [{ key: 'delayMs', label: 'Delay', type: 'integer', min: 0, max: 1000, required: true }],
      }];
    },
  });
  const [{ values }] = (await datasets.create(context, reliabilityDataset, 'reliability')).cases;
  assert.deepEqual(values, reliabilityDataset.cases[0].values);
  assert.equal(registryReads, 1);
  await assert.rejects(datasets.create(context, {
    ...reliabilityDataset, cases: [{ ...reliabilityDataset.cases[0], input: '', expectedOutput: 'answer' }],
  }, 'invalid-reliability-input'), errorCode('DATASET_INVALID_CASE'));
  const save = (values: Record<string, string | number>) => datasets.create(context, {
    ...reliabilityDataset, cases: [{ ...reliabilityDataset.cases[0], values }],
  }, 'invalid-reliability');
  await assert.rejects(save({}), errorCode('DATASET_FAULT_MODE_REQUIRED'));
  await assert.rejects(save({ fault_injection_type: 'unknown' }), errorCode('DATASET_FAULT_MODE_UNKNOWN'));
  await assert.rejects(save({ ...values, submode: 'unknown' } as Record<string, string | number>), errorCode('DATASET_FAULT_SUBMODE_INVALID'));
  await assert.rejects(save({ fault_injection_type: 'delay' }), errorCode('DATASET_FAULT_PARAMETER_INVALID'));
  await assert.rejects(save({ fault_injection_type: 'delay', delayMs: 1001 }), errorCode('DATASET_FAULT_PARAMETER_INVALID'));
  await assert.rejects(save({ fault_injection_type: 'delay', delayMs: 1.5 }), errorCode('DATASET_FAULT_PARAMETER_INVALID'));
  await assert.rejects(save({ fault_injection_type: 'delay', delayMs: '100' }), errorCode('DATASET_FAULT_PARAMETER_INVALID'));
});

test('reliability cases require a configured fault catalog', async () => {
  const datasets = createDatasetService(storage());
  await assert.rejects(datasets.create(context, reliabilityDataset, 'reliability-no-catalog'),
    errorCode('DATASET_FAULT_REGISTRY_UNAVAILABLE'));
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
