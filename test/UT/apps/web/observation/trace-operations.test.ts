import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import { createTraceOperations, readTracePageFilters, resolveTracePageFilters, traceAgentLabel, traceFilterParams, traceListSelectionId, tracePageFilterParams, traceProductSourceLabel } from '../../../../../apps/web/src/lib/api/modules/observation/trace-operations';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { tracePageItems } from '../../../../../apps/web/src/lib/modules/observation/trace-page-items';

test('applies server filters and binds the cursor to the same filtered request', async () => {
  const api = createTraceOperations(async input => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.equal(url.pathname, '/v1/projects/team%20A/observation/observation-data');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      fields: 'light', query: 'failure #1', timeFrom: '2026-11-10T01:00:00.000Z',
      timeTo: '2026-11-10T02:00:00.000Z', tagIds: 'v1,b2', framework: 'opencode', cursor: 'x+y',
    });
    return Response.json({ items: [], nextCursor: 'after' });
  });
  assert.equal((await api.list('team A', {
    query: 'failure #1', timeFrom: '2026-11-10T01:00:00.000Z', timeTo: '2026-11-10T02:00:00.000Z',
    tagIds: 'v1,b2', framework: 'opencode',
  }, 'x+y')).nextCursor, 'after');
  assert.throws(() => traceFilterParams({ timeFrom: '2026-11-11', timeTo: '2026-11-10' }), /WEB_TRACE_TIME_RANGE/);
});

test('requires an exact canonical trace match before allowing execution tags', async () => {
  const api = createTraceOperations(async () => Response.json({ items: [
    { traceId: 'other', executionId: 'wrong' }, { traceId: 'trace', executionId: 'right' },
  ] }));
  assert.equal(await api.findExecution('team', 'trace'), 'right');
  await assert.rejects(api.findExecution('team', 'missing'), /WEB_TRACE_EXECUTION_NOT_FOUND/);
});

test('legacy execution links find the exact subagent outside the filtered page and preserve list state', async () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const api = createTraceOperations(async (input, init) => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.equal(url.pathname, '/v1/projects/team/observation/observation-data');
    assert.deepEqual(Object.fromEntries(url.searchParams), { executionId: 'child+run', fields: 'light' });
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ items: [
      { executionId: 'other', traceId: 'wrong' },
      { executionId: 'child+run', traceId, isSubagent: true, spanId },
    ] });
  });
  const query = new URLSearchParams('executionId=child%2Brun&taskId=original&agent=opencode&page=7');
  const href = new URL(await api.resolveLegacyTraceHref('team', query) ?? '', 'https://frontend.test');
  assert.equal(href.pathname, '/trace/' + traceId);
  assert.equal(href.searchParams.get('spanId'), spanId);
  assert.equal(href.searchParams.get('returnFilters'), 'agentName=opencode&page=7');
});

test('legacy task links fall back to the same execution ID and retain a supported step and workflow return', async () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const requests: string[] = [];
  const api = createTraceOperations(async input => {
    const url = new URL(String(input), 'https://frontend.test');
    requests.push(url.search);
    return Response.json({ items: url.searchParams.has('taskId') ? [] :
      [{ executionId: 'dify:task', traceId, framework: 'dify' }] });
  });
  const query = new URLSearchParams({ taskId: 'dify:task', step: spanId, workflowTaskId: 'dify:workflow' });
  const href = new URL(await api.resolveLegacyTraceHref('team', query) ?? '', 'https://frontend.test');
  assert.equal(href.pathname, '/trace/' + traceId);
  assert.equal(href.searchParams.get('spanId'), spanId);
  assert.equal(href.searchParams.get('workflowTaskId'), 'dify:workflow');
  assert.deepEqual(requests, ['?taskId=dify%3Atask&fields=light', '?executionId=dify%3Atask&fields=light']);
});

test('legacy lookup preserves access errors without falling back to another request', async () => {
  let requests = 0;
  const api = createTraceOperations(async () => {
    requests++;
    return Response.json({
      code: 'FORBIDDEN', error_id: 'error', request_id: 'request', retryable: false, message: 'Permission denied',
    }, { status: 403 });
  });
  await assert.rejects(api.resolveLegacyTraceHref('team', new URLSearchParams('taskId=task')), error =>
    error instanceof ApiRequestError && error.status === 403);
  assert.equal(requests, 1);
});

test('adds, replaces and removes the requested tag in project scope and retains coded failures', async () => {
  const calls: [string, string | undefined, unknown][] = [];
  const api = createTraceOperations(async (input, init) => {
    calls.push([String(input), init?.method, init?.body && JSON.parse(String(init.body))]);
    return Response.json({ tags: [] });
  });
  await api.addTags('team','e+x',['tag1']);
  await api.replaceTags('team','e+x',[]);
  await api.removeTag('team','e+x','tag&2');
  assert.deepEqual(calls, [
    ['/v1/projects/team/observation/executions/e%2Bx/tags','POST',{tagIds:['tag1']}],
    ['/v1/projects/team/observation/executions/e%2Bx/tags','PUT',{tagIds:[]}],
    ['/v1/projects/team/observation/executions/e%2Bx/tags?tagId=tag%262','DELETE',undefined],
  ]);
  const denied = createTraceOperations(async () => Response.json({
    code:'FORBIDDEN', error_id:'error', request_id:'request', retryable:false, message:'权限不足',
  }, { status:403 }));
  await assert.rejects(denied.tags('team','e'), error =>
    error instanceof ApiRequestError && error.details.error_id === 'error');
});

test('sends typed advanced filter clauses and rejects unsupported fields locally', () => {
  const clauses = [{ column: 'tokens', operator: '>=', value: 100 }, { column: 'query', operator: 'contains', value: '答复' }];
  assert.deepEqual(JSON.parse(traceFilterParams({ filters: JSON.stringify(clauses) }).get('filters') ?? ''), clauses);
  assert.throws(() => traceFilterParams({ filters: '[{"column":"unknown","operator":"=","value":"bad"}]' }), /WEB_TRACE_ADVANCED_FILTER/);
  assert.throws(() => traceFilterParams({ filters: '[{"column":"tokens","operator":">","value":"bad"}]' }), /WEB_TRACE_ADVANCED_FILTER/);
});

test('loads compact filter choices in the current project without paging through executions', async () => {
  const filterOptions = { frameworks: ['opencode'], sources: ['cli'], agents: ['main'], users: [] };
  const api = createTraceOperations(async input => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.equal(url.pathname, '/v1/projects/team/observation/observation-data');
    assert.deepEqual(Object.fromEntries(url.searchParams), { scope: 'all', summary: 'statistics', includeFilterOptions: 'true' });
    return Response.json({ total: 1, failedCount: 0, avgLatencyMs: 20, toolErrorRate: 0, filterOptions });
  });
  assert.deepEqual(await api.filterOptions('team'), filterOptions);
});

test('keeps ingestion protocols out of the product filter while preserving REST queries', async () => {
  const filterOptions = { frameworks: ['opencode'], sources: ['otlp', 'cli', 'otlp-log', 'ide'], agents: [] };
  const api = createTraceOperations(async () => Response.json({ filterOptions }));
  assert.deepEqual((await api.filterOptions('team')).sources, ['cli', 'ide']);
  assert.deepEqual(readTracePageFilters(new URLSearchParams('source=otlp&agent=main')), { agentName: 'main' });
  assert.equal(traceFilterParams({ sourceKind: 'otlp' }).get('sourceKind'), 'otlp');
});

test('reads counted candidates from the current project and hides protocol-only sources', async () => {
  const signal = new AbortController().signal;
  const api = createTraceOperations(async (input, init) => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.equal(url.pathname, '/v1/projects/team/observation/observation-data');
    assert.deepEqual(Object.fromEntries(url.searchParams), { scope: 'all', facet: 'values', column: 'sourceKind' });
    assert.equal(init?.signal, signal);
    return Response.json({ values: [{ value: 'otlp', count: 7 }, { value: 'ide', count: 3 }] });
  });
  assert.deepEqual(await api.facetValues('team', 'sourceKind', signal), [{ value: 'ide', count: 3 }]);
});

test('displays xiaoO default aliases as xiaoo without renaming other agents or changing trace filters', () => {
  const row = { executionId: 'run', timestamp: '', status: 'success', framework: 'xiaoo', agentName: 'defaultagent' };
  for (const locale of ['zh', 'en'] as const) {
    const t = createTranslator(locale);
    assert.equal(traceAgentLabel(row, t), 'xiaoo');
    assert.equal(traceAgentLabel({ ...row, framework: 'unknown', platform: 'xiaoO', agentName: 'main' }, t), 'xiaoo');
    assert.equal(traceAgentLabel({ ...row, agentName: undefined, agents: ['defaultagent'] }, t), 'xiaoo');
    assert.equal(traceAgentLabel({ ...row, agentLabel: 'defaultagent' }, t), 'xiaoo');
    assert.equal(traceAgentLabel({ ...row, agentLabel: 'Custom' }, t), 'Custom');
    assert.equal(traceAgentLabel({ ...row, agentName: 'preset-result-answer' }, t), 'preset-result-answer');
    assert.equal(traceAgentLabel({ ...row, framework: 'opencode' }, t), 'defaultagent');
    assert.equal(traceAgentLabel({ ...row, framework: undefined }, t), 'defaultagent');
  }
  assert.equal(traceFilterParams({ agentName: row.agentName }).get('agentName'), 'defaultagent');
});

test('uses the legacy product source names for trace rows and hides transport-only values', () => {
  assert.equal(traceProductSourceLabel('cli'), 'CLI');
  assert.equal(traceProductSourceLabel(' IDE '), 'IDE');
  assert.equal(traceProductSourceLabel('desktop'), 'Desktop');
  assert.equal(traceProductSourceLabel('app_server'), 'App Server');
  assert.equal(traceProductSourceLabel('custom'), 'custom');
  assert.equal(traceProductSourceLabel(' OTLP '), undefined);
  assert.equal(traceProductSourceLabel('otlp-log'), undefined);
  assert.equal(traceProductSourceLabel(''), undefined);
});

test('legacy links and time presets resolve to project query filters without forwarding UI keys', () => {
  const simple = readTracePageFilters(new URLSearchParams('q=test&agent=root&source=cli&scope=root&time=30m&page=4&size=50&tagIds=&bizTag=example'));
  const now = Date.parse('2026-12-01T08:00:00.000Z');
  assert.equal(simple.page, '4');
  assert.equal(simple.size, '50');
  assert.deepEqual(Object.fromEntries(traceFilterParams(resolveTracePageFilters(simple, now))), {
    query: 'test', timeFrom: '2026-12-01T07:30:00.000Z', tagIds: 'example', agentName: 'root', sourceKind: 'cli', ownership: 'user', scope: 'main',
  });
  assert.equal(traceFilterParams(resolveTracePageFilters({ ownership: 'all', scope: 'subagent' }, now)).toString(), 'scope=subagent');
  assert.equal(traceFilterParams(resolveTracePageFilters({ timeTo: '2026-12-01T08:00:00Z' }, now)).get('timeTo'), '2026-12-01T08:00:00.000Z');
});


test('links numbered pages to filtered results and keeps pagination keys unique across window transitions', async () => {
  const api = createTraceOperations(async input => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      framework: 'workbuddy', fields: 'light', page: '4', limit: '20',
    });
    return Response.json({ items: [] });
  });
  assert.deepEqual((await api.page('team', { framework: 'workbuddy' }, 4, 20)).items, []);
  const invalid = readTracePageFilters(new URLSearchParams('page=-5&size=30&tagIds=v1&bizTag=other'));
  assert.deepEqual(invalid, { tagIds: 'v1' });

  assert.deepEqual(tracePageItems(5, 11), [1, 'left-gap', 4, 5, 6, 'right-gap', 11]);
  for (const last of [1, 2, 7, 8, 11, 51]) {
    for (let page = 1; page <= last; page++) {
      const items = tracePageItems(page, last);
      assert.equal(new Set(items.map(String)).size, items.length);
      const numbers = items.filter(value => typeof value === 'number');
      assert.equal(numbers[0], 1);
      assert.equal(numbers.at(-1), last);
      assert.equal(numbers.filter(value => value === page).length, 1);
      assert.ok(numbers.every((value, i) => i === 0 || value > numbers[i - 1]));
      if (last <= 7) assert.equal(items.length, last);
    }
  }
});


test('keeps the root and independently selected child Agent rows distinct', () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const record = { executionId: traceId, traceId, timestamp: '2026-12-01T08:00:00Z', status: 'success' };
  assert.equal(traceListSelectionId(record), traceId);
  assert.equal(traceListSelectionId({ ...record, isSubagent: true, spanId }), traceId + ':' + spanId);
  assert.equal(traceListSelectionId({ ...record, traceId: undefined }), undefined);
});

test('keeps the selected end instant in the URL and includes it using the REST exclusive boundary', () => {
  const picked = '2026-12-01T12:06:12.000Z';
  const filters = { time: 'custom', timeFrom: picked, timeTo: picked };
  assert.equal(tracePageFilterParams(filters).toString(),
    'timeFrom=2026-12-01T12%3A06%3A12.000Z&timeTo=2026-12-01T12%3A06%3A12.000Z&time=custom');
  assert.deepEqual(readTracePageFilters(tracePageFilterParams(filters)), filters);
  const query = traceFilterParams(resolveTracePageFilters(filters, 0));
  assert.equal(query.get('timeFrom'), picked);
  assert.equal(query.get('timeTo'), '2026-12-01T12:06:12.001Z');
  assert.throws(() => tracePageFilterParams({ ...filters, timeTo: '2026-12-01T12:06:11Z' }), /WEB_TRACE_TIME_RANGE/);
  assert.throws(() => traceFilterParams(filters), /WEB_TRACE_TIME_RANGE/);
});

test('preserves comma-containing exact option values when a filter is restored from the URL', () => {
  const value = ['custom,embedded', 'cli', 'cli'];
  const query = traceFilterParams({ filters: JSON.stringify([{ column: 'sourceKind', operator: 'any of', value }]) });
  assert.deepEqual(JSON.parse(query.get('filters') ?? ''), [
    { column: 'sourceKind', operator: 'any of', value: ['custom,embedded', 'cli'] },
  ]);
});
