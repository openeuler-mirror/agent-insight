import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuickstartGuideApi, type QuickstartGuideState } from '../../../../../apps/web/src/lib/api/quickstart-guide';
import { langfuseTraceConfig } from '../../../../../apps/web/src/lib/api/client-install';

test('guide state belongs to the session and writes only supplied progress fields', async () => {
  const initial: QuickstartGuideState = {
    guideDisabled: false, currentStep: 2, completedSteps: ['access'], skippedSteps: [],
    dismissedAt: null, lastShownAt: null,
  };
  const calls: { route: string; method: string | undefined; payload: unknown }[] = [];
  const api = createQuickstartGuideApi(async (route, request) => {
    assert.equal(request?.credentials, 'same-origin');
    assert.equal(new Headers(request?.headers).has('x-user-id'), false);
    const payload = request?.body ? JSON.parse(String(request.body)) : undefined;
    calls.push({ route: String(route), method: request?.method, payload });
    return Response.json({ ...initial, ...payload, user: 'response-fields-are-projected' });
  });
  assert.deepEqual(await api.read(), initial);
  assert.deepEqual(await api.update({ currentStep: 0, completedSteps: [], skippedSteps: [], dismissedAt: null }), {
    ...initial, currentStep: 0, completedSteps: [],
  });
  assert.deepEqual(calls, [
    { route: '/v1/platform/guide', method: undefined, payload: undefined },
    { route: '/v1/platform/guide', method: 'POST', payload: { currentStep: 0, completedSteps: [], skippedSteps: [], dismissedAt: null } },
  ]);
});

test('Langfuse uses the project scope plus the SDK trace suffix and credential placeholders', () => {
  const config = langfuseTraceConfig('https://insight.example/', 'workspace_1');
  assert.equal(config.base, 'https://insight.example/v1/projects/workspace_1/observation/langfuse');
  assert.equal(config.traceEndpoint, config.base + '/api/public/otel/v1/traces');
  assert.match(config.environment, /LANGFUSE_PUBLIC_KEY=<ACCOUNT_USERNAME>/);
  assert.match(config.environment, /LANGFUSE_SECRET_KEY=<ACCOUNT_API_KEY>/);
});
