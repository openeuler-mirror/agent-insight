import assert from 'node:assert/strict';
import test from 'node:test';
import { createTavilySearch } from '../../../../../packages/core/foundation/model-config/adapters/tavily';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const context = { projectId: 'internal', principalId: 'owner', requestId: 'request' };

test('Tavily uses the fixed search endpoint, bounds snippets and does not fetch result links', async () => {
  let calls = 0;
  const search = createTavilySearch((async (url, init) => {
    calls++;
    assert.equal(String(url), 'https://api.tavily.com/search');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-search-key');
    assert.deepEqual(JSON.parse(String(init?.body)), { query: 'Order lookup', search_depth: 'basic', max_results: 4, include_raw_content: false });
    return Response.json({ results: [
      { title: 'Useful result', url: 'https://example.test/reference', content: 'x'.repeat(1_500) },
      { title: 'Unsupported source', url: 'file:///private/document', content: 'discarded' },
      { title: 'Credentials in URL', url: 'https://user:password@example.test/ref', content: 'discarded' },
    ] });
  }) as typeof fetch);
  assert.deepEqual(await search(context, 'Order lookup', 'test-search-key'),
    [{ title: 'Useful result', url: 'https://example.test/reference', content: 'x'.repeat(800) }]);
  assert.equal(calls, 1);
});

test('Tavily provider failures return a stable sanitized error', async () => {
  const search = createTavilySearch((async () => Response.json({ secret: 'do-not-return' }, { status: 403 })) as typeof fetch);
  await assert.rejects(search(context, 'Order lookup', 'test-search-key'), error => {
    assert.ok(error instanceof ApplicationError);
    assert.equal(error.definition.code, 'MODEL_WEB_SEARCH_FAILED');
    assert.doesNotMatch(String(error), /do-not-return|test-search-key/);
    return true;
  });
});
