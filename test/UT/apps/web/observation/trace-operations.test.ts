import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTraceOperations, traceFilterParams } from '../../../../../apps/web/src/lib/api/trace-operations';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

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
