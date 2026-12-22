import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuickstartGuideApi, type QuickstartGuideState } from '../../../../../apps/web/src/lib/api/modules/foundation/quickstart/quickstart-guide';
import { langChainTraceConfig } from '../../../../../apps/web/src/lib/api/modules/foundation/device-management/client-install';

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

test('the Python integration shows a scoped Trace endpoint and a placeholder before key retrieval', () => {
  const config = langChainTraceConfig('https://insight.example/', 'workspace_1');
  assert.equal(config.traceEndpoint, 'https://insight.example/v1/projects/workspace_1/observation/otlp/v1/traces');
  assert.match(config.environment, /AGENT_INSIGHT_PLATFORM_URL=https:\/\/insight.example\n/);
  assert.match(config.environment, /AGENT_INSIGHT_CAPTURE_TOKEN=replace-with-personal-api-key/);
});
