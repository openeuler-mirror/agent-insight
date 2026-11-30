import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentDeviceTargets } from '../../../../packages/core/evaluation/application/experiment-device-targets';
import { parseExperimentDraft } from '../../../../packages/core/evaluation/experiment-input';

const dataset = { id: '8c4b940d-f183-4882-8814-0d73cf6a2af8', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
const evaluators = [{ key: 'preset-text-exact-match', version: '1.0.0' }];
const selection = { caseId: 'case-1', traceId: 'b'.repeat(32), revision: 'c'.repeat(64), spanId: 'd'.repeat(16) };

test('requires exact Trace snapshots and rejects ambiguous duplicate case mappings', () => {
  const input = { name: 'Order experiment', plan: { mode: 'score_only', dataset, evaluators, evidence: [selection] } };
  assert.deepEqual(parseExperimentDraft(input), input);
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [selection, selection] } }),
    error => (error as { definition?: { code: string } }).definition?.code === 'EXPERIMENT_INVALID_PLAN');
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [{ ...selection, revision: '' }] } }));
});

test('preserves a selected device and model in a validated experiment plan', () => {
  const deviceSelection = { clientId: 'device-123', platform: 'opencode', agent: 'opencode', model: 'company/model-2' };
  const draft = { name: 'Device experiment', plan: { mode: 'device_execute_then_score', dataset, evaluators,
    executionTarget: 'registered-device', deviceSelection } };
  assert.deepEqual(parseExperimentDraft(draft), draft);
  assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...draft.plan, deviceSelection: { ...deviceSelection, clientId: '../other' } } }));
});

test('lists online OpenCode devices in the calling owner scope', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const device = { name: 'runner', hostname: 'local-runner', lastSeenAt: '2026-11-29T00:00:00Z' };
  const inventory = createExperimentDeviceTargets({
    async listRegistered(subject) {
      assert.deepEqual(subject, context);
      return [
        { ...device, id: 'mine', status: 'online', platforms: [{ id: 'opencode', models: ['local/main', 'local/main', 'invalid'] }] },
        { ...device, id: 'offline', status: 'offline', platforms: [{ id: 'opencode' }] },
        { ...device, id: 'unsupported', status: 'online', platforms: [{ id: 'openjiuwen' }] },
      ];
    },
  }, { clientId: 'configured', canUse: () => false });
  const { agents } = await inventory(context);
  assert.deepEqual(agents.map(agent => agent.name), ['opencode']);
  assert.deepEqual(agents[0].targets, [{ targetKey: 'registered-device', clientId: 'mine', hostname: 'local-runner',
    platform: 'opencode', agent: 'opencode', models: [{ id: 'local/main', label: 'local/main' }],
    supportsGenericTrace: true, supportsFaultInjection: false }]);
});
