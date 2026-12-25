import { deepEqual, equal, match, notEqual, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { datasetCaseTrajectory, datasetDetailHref, parseGeneratedDatasetCases, parseDatasetCases, readConversationPreview } from '../../../../../apps/web/src/lib/modules/evaluation/dataset-presentation';
import { readRequiredTools } from '../../../../../apps/web/src/lib/modules/evaluation/dataset-tool-expectations';
import { readCatalogForm, serializeCatalogForm } from '../../../../../apps/web/src/lib/modules/evaluation/tool-catalog-form';

test('previews archived turns with stable fallback IDs and retains historical rules', () => {
  const expectation = { outputMatch: 'exact', requiredTools: [{ name: 'lookup', arguments: { id: 3 } }], blocking: false };
  deepEqual(readConversationPreview([{ input: 'Read order', expectedOutput: 'Ready', expectation }, { id: 'finish', input: 'Confirm' }]), [
    { id: 'turn-1', input: 'Read order', expectedOutput: 'Ready', expectation },
    { id: 'finish', input: 'Confirm', expectedOutput: '', expectation: {} },
  ]);
  equal(readConversationPreview([{ input: '   ' }]), undefined);
  equal(readConversationPreview([{ input: 'Start' }, { id: 'turn-1', input: 'Duplicate' }]), undefined);
  equal(readConversationPreview([{ input: 'Start', expectation: 'invalid' }]), undefined);
});

test('dataset imports preserve quoted CSV fields and assign UUIDs on HTTP origins', t => {
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  t.mock.getter(globalThis, 'crypto', () => ({ getRandomValues }));
  const csv = 'input,reference_output,trajectory\r\n"Check, please","Answer ""yes""","Step 1"\r\n"multiline\ninput",ok,';
  const result = parseDatasetCases(csv, 'cases.csv');
  deepEqual(result.cases.map(({ input, expectedOutput, trajectory }) => ({ input, expectedOutput, trajectory })), [
    { input: 'Check, please', expectedOutput: 'Answer "yes"', trajectory: 'Step 1' },
    { input: 'multiline\ninput', expectedOutput: 'ok', trajectory: '' },
  ]);
  const [first, second] = result.cases.map(item => item.id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  match(first, uuid);
  match(second, uuid);
  notEqual(first, second);
});

test('CSV imports reject unclosed and misplaced quotes', () => {
  throws(() => parseDatasetCases('input,expected_output\ntest,"unclosed', 'cases.csv'), /WEB_DATASET_CSV_UNCLOSED_QUOTE/);
  throws(() => parseDatasetCases('input,expected_output\ntest,bad"quote"', 'cases.csv'), /WEB_DATASET_CSV_QUOTE/);
  throws(() => parseDatasetCases('input,expected_output\ntest,"quoted"suffix', 'cases.csv'), /WEB_DATASET_CSV_QUOTE/);
});

test('CSV imports require both header roles or two positional columns', () => {
  throws(() => parseDatasetCases('input\ntest', 'cases.csv'), /WEB_DATASET_CSV_HEADERS/);
  throws(() => parseDatasetCases('expected_output,trajectory\nanswer,step', 'cases.csv'), /WEB_DATASET_CSV_HEADERS/);
  throws(() => parseDatasetCases('single column', 'cases.csv'), /WEB_DATASET_CSV_COLUMNS/);
});

test('CSV imports keep output-only cases and accept legacy localized headers', () => {
  const result = parseDatasetCases('问题描述,预期回答,轨迹描述\n,answer,step', 'cases.csv');
  deepEqual(result.cases.map(({ input, expectedOutput, trajectory }) => ({ input, expectedOutput, trajectory })), [
    { input: '', expectedOutput: 'answer', trajectory: 'step' },
  ]);
  equal(result.skipped, 0);
});

test('dataset imports normalize legacy JSON aliases and keep structured evaluator fields', () => {
  const result = parseDatasetCases(JSON.stringify([
    { question: 'test', output: 'expected', agent_trace: [{ action: 'read' }], available_tools: ['read'],
      rootCauses: ['expected'], rootCauseMeta: { digest: 'cached' } },
    { output: 'missing input' },
  ]), 'cases.json');
  equal(result.skipped, 0);
  equal(result.cases[1].expectedOutput, 'missing input');
  equal(result.cases[0].input, 'test');
  equal(result.cases[0].expectedOutput, 'expected');
  equal(result.cases[0].trajectory, '[{"action":"read"}]');
  deepEqual(result.cases[0].values, { available_tools: ['read'] });
  deepEqual(result.cases[0].rootCauses, ['expected']);
  deepEqual(result.cases[0].rootCauseMeta, { digest: 'cached' });
  const archived = { ...result.cases[0], values: { trace: [{ action: 'legacy' }] } };
  equal(datasetCaseTrajectory(archived), '[{"action":"read"}]');
  equal(datasetCaseTrajectory({ ...archived, trajectory: '' }), '[{"action":"legacy"}]');
});

test('collects separately entered tool arguments with their original JSON types', () => {
  const form = new FormData();
  form.append('turn:tool', 'search');
  form.set('turn:tool:search:name', 'search');
  for (const [key, type, value] of [['count', 'number', '2'], ['cached', 'boolean', 'false'],
    ['empty', 'null', ''], ['filter', 'json', '{"status":["open"]}'], ['label', 'text', '002']]) {
    const field = 'turn:tool:search';
    form.append(field + ':argument', key);
    form.set(field + ':' + key + ':key', key);
    form.set(field + ':' + key + ':type', type);
    form.set(field + ':' + key + ':value', value);
  }
  deepEqual(readRequiredTools(form, 'turn'), [{ name: 'search', arguments: {
    count: 2, cached: false, empty: null, filter: { status: ['open'] }, label: '002',
  } }]);
  form.set('turn:tool:search:label:key', 'count');
  throws(() => readRequiredTools(form, 'turn'), /Duplicate tool argument/);
});

test('updates named catalog parameters while preserving complex schema and wrapped Skill data', () => {
  const initial = { schemaVersion: 1, availableSkills: [{ name: 'read' }], availableTools: [{
    name: 'search', inputSchema: { type: 'object', additionalProperties: false, required: ['query'],
      properties: { query: { type: 'string', pattern: '^A' }, selection: { oneOf: [{ type: 'object' }] } } },
  }] };
  const editable = readCatalogForm(initial);
  editable.tools[0].parameters[0].name = 'searchText';
  deepEqual(serializeCatalogForm(editable), { ...initial, availableTools: [{
    ...initial.availableTools[0], inputSchema: { ...initial.availableTools[0].inputSchema, required: ['searchText'],
      properties: { searchText: { type: 'string', pattern: '^A' }, selection: { oneOf: [{ type: 'object' }] } } },
  }] });
  deepEqual(serializeCatalogForm(readCatalogForm([])), []);
  equal(serializeCatalogForm(readCatalogForm(undefined)), '');
});

test('generated datasets preserve whitespace and reject a whole import with extra or missing columns', () => {
  const { cases } = parseGeneratedDatasetCases('reference_output,input\r\n"  cafe\u0301  ","a\r\nb"');
  equal(cases[0].expectedOutput, '  café  ');
  equal(cases[0].input, 'a\nb');
  throws(() => parseGeneratedDatasetCases('[{"input":"x","reference_output":"y"},{"input":"z"}]'), /WEB_DATASET_GENERATED_COLUMNS/);
  throws(() => parseGeneratedDatasetCases('input,reference_output,extra\nx,y,z'), /WEB_DATASET_GENERATED_COLUMNS/);
});


test('dataset previews keep the selected version and the experiment origin on detail links', () => {
  equal(datasetDetailHref('orders/a'), '/dataset/orders%2Fa');
  equal(datasetDetailHref('orders/a', { revision: 'v 2', fromExperiment: true }),
    '/dataset/orders%2Fa?revision=v+2&from=experiment');
  equal(datasetDetailHref('orders/a', { caseId: 'case#1', fromExperiment: true }),
    '/dataset/orders%2Fa?case=case%231&from=experiment');
});
