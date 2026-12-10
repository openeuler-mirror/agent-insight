import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createCodingDemoService } from '../../../../packages/core/coding-demo/application/coding-demo';
import type { DemoRunView, DemoSessionView } from '../../../../packages/core/coding-demo/interfaces/types';

const now = '2026-12-09T00:00:00.000Z';
const context = { principalId: 'alice', projectId: 'p', workspaceId: 'w', requestId: 'lifecycle-test' };
const files = { 'package.json': '{}' };
const code = (value: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === value;

function run(step: DemoRunView['step'], overrides: Partial<DemoRunView> = {}): DemoRunView {
  return { id: 'run_1', step, version: step === 'round2' ? 'v2' : 'v1', skillName: 'patchCodingAgent',
    skillVersion: 1, taskId: null, executionId: null, commandId: 'run_1', status: 'pending', acceptance: null,
    errorCode: null, errorMessage: null, startedAt: now, completedAt: null, ...overrides };
}

function session(currentStep: DemoSessionView['currentStep'], runs: DemoRunView[] = []): DemoSessionView {
  return { id: 'demo_1', scenario: 'coding', status: 'active', clientId: 'device_1', currentStep,
    state: { schemaVersion: 1, currentStep, steps: { [currentStep]: { status: 'running', runId: runs[0]?.id } } },
    baseline: null, skillName: 'patchCodingAgent', createdAt: now, updatedAt: now, runs };
}

function harness(initial: DemoSessionView, options: {
  ensure?: (args: unknown[]) => Promise<void>;
  result?: () => Promise<{ state: string }>;
  commands?: readonly { type: string; version: string }[];
  diagnosis?: {
    getDebug?: () => Promise<unknown>;
    submitDebug?: (...args: unknown[]) => Promise<unknown>;
  };
  change?: (current: DemoSessionView, change: (value: DemoSessionView) => DemoSessionView) => DemoSessionView;
} = {}) {
  let stored = structuredClone(initial);
  const skillCalls: string[] = [];
  const ensureCalls: unknown[][] = [];
  const submitCalls: unknown[][] = [];
  const service = createCodingDemoService({
    records: {
      current: async () => structuredClone(stored),
      get: async () => structuredClone(stored),
      create: async (_context, value) => { stored = value; return structuredClone(value); },
      change: async (_context, _id, change) => {
        stored = options.change ? options.change(stored, change) : change(structuredClone(stored));
        return structuredClone(stored);
      },
    },
    devices: { listRegistered: async () => [{ id: 'device_1', name: 'device', hostname: 'device', status: 'online',
      lastSeenAt: now, platforms: [{ id: 'opencode' }],
      commands: options.commands ?? [{ type: 'coding-demo.run', version: '1' }] }] },
    runs: {
      result: options.result ?? (async () => ({ state: 'received' })),
      ensure: async (...args: unknown[]) => { ensureCalls.push(args); await options.ensure?.(args); },
      enqueue: async () => {},
    },
    browser: {
      getTraceListStatistics: async () => ({ total: 1 }),
      listExecutions: async () => ({ items: [] }),
      deleteExecutions: async () => 1,
    },
    tags: { listTags: async () => [], createTag: async () => ({ id: 'tag' }), addExecutionTags: async () => [] },
    diagnosis: {
      getDebug: async () => options.diagnosis?.getDebug ? options.diagnosis.getDebug() : { row: { status: 'running' } },
      submitDebug: async (...args: unknown[]) => {
        submitCalls.push(args);
        return options.diagnosis?.submitDebug ? options.diagnosis.submitDebug(...args) : { row: { status: 'running' } };
      },
      importReport: async () => undefined,
    },
    skills: {
      getSkill: async () => ({ versions: [{ version: 1 }] }),
      getVersion: async () => ({ content: 'baseline', version: 1 }),
      getFile: async () => ({ content: 'skill-v1' }),
      storeVersionedSkill: async (_context, _name, input) => {
        if (input.createIfMissing) return { version: 1 };
        skillCalls.push('create');
        return { version: 2 };
      },
      activateVersion: async () => { skillCalls.push('activate'); return { version: 2 }; },
    },
    modelReady: async () => true,
    files,
    baselineSkill: '---\nname: patchCodingAgent\nversion: 1\ndescription: baseline\n---\n\nbaseline\n',
    optimizedSkill: '---\nname: patchCodingAgent\nversion: 2\ndescription: optimized\n---\n\noptimized\n',
  } as Parameters<typeof createCodingDemoService>[0]);
  return { service, stored: () => stored, set: (value: DemoSessionView) => { stored = value; },
    ensureCalls, skillCalls, submitCalls };
}

test('re-enqueues a persisted run whose command was never enqueued after an interruption', async () => {
  const pending = run('round1');
  const h = harness(session('round1', [pending]), { result: async () => ({ state: 'missing' }) });
  await h.service.refresh(context, 'demo_1');
  assert.equal(h.ensureCalls.length, 1);
  assert.deepEqual(h.ensureCalls[0].slice(0, 4), [context, 'demo_1', 'device_1', pending]);
  assert.equal(h.ensureCalls[0][4], files);
  assert.equal(h.ensureCalls[0][5], 'skill-v1');
  assert.equal(h.stored().runs[0].status, 'pending');
});

test('fails a run instead of throwing when the target device is no longer accessible', async () => {
  const pending = run('round1');
  const h = harness(session('round1', [pending]), { result: async () => {
    throw new ApplicationError({ code: 'DEVICE_COMMAND_FORBIDDEN', category: 'forbidden',
      safeMessage: 'No access to this device command.', retryable: false });
  } });
  await h.service.refresh(context, 'demo_1');
  assert.equal(h.stored().runs[0].status, 'failed');
  assert.equal(h.stored().runs[0].errorCode, 'DEMO_CLIENT_UNAVAILABLE');
  assert.equal(h.stored().state.steps.round1?.status, 'failed');
});

test('confirm loses the race with skip without publishing the optimized Skill', async () => {
  const awaiting = session('optimize');
  awaiting.state.steps.optimize = { status: 'awaiting_confirmation' };
  awaiting.state.initialSkillVersion = 1;
  const h = harness(awaiting, {
    change: (current, change) => {
      // Another request skipped the step and committed before this transaction acquired the row.
      const skipped = { ...current, currentStep: 'round2' as const,
        state: { ...current.state, currentStep: 'round2' as const,
          steps: { ...current.state.steps, optimize: { status: 'skipped' as const } } } };
      return change(skipped);
    },
  });
  await assert.rejects(h.service.apply(context, 'demo_1', { type: 'confirm', step: 'optimize' }), code('DEMO_STEP_OUT_OF_ORDER'));
  assert.deepEqual(h.skillCalls, []);
});

test('confirm publishes the optimized Skill only after the state transition commits', async () => {
  const awaiting = session('optimize');
  awaiting.state.steps.optimize = { status: 'awaiting_confirmation' };
  awaiting.state.initialSkillVersion = 1;
  const h = harness(awaiting);
  const result = await h.service.apply(context, 'demo_1', { type: 'confirm', step: 'optimize' });
  assert.deepEqual(h.skillCalls, ['create', 'activate']);
  assert.equal(h.stored().currentStep, 'round2');
  assert.equal(h.stored().state.steps.optimize?.status, 'done');
  assert.equal(h.stored().state.optimizedSkillVersion, 2);
  assert.equal(result.session?.state.optimizedSkillVersion, 2);
});

test('creating a session requires an online client that advertises the demo capability', async () => {
  const unsupported = harness(session('access'), { commands: [] });
  await assert.rejects(unsupported.service.createSession(context), code('DEMO_CLIENT_REQUIRED'));

  const supported = harness(session('access'));
  const created = await supported.service.createSession(context);
  assert.equal(created.session?.clientId, 'device_1');
});

test('binds a new diagnosis attempt to the current round1 execution', async () => {
  const current = session('diagnose');
  current.state.steps.diagnose = { status: 'idle' };
  current.runs = [run('round1', { executionId: 'execution-2', traceId: 'b'.repeat(32), status: 'succeeded' })];
  const h = harness(current);
  await h.service.apply(context, 'demo_1', { type: 'run', step: 'diagnose' });
  assert.equal(h.submitCalls.length, 1);
  assert.equal(h.submitCalls[0][1], 'execution-2');
  const request = h.submitCalls[0][2] as { key: string; force: boolean };
  assert.match(request.key, /^coding-demo-demo_1-[a-f0-9]{16}-run_[a-f0-9]{24}$/);
  assert.equal(request.force, false);
  assert.equal(h.stored().state.diagnosisExecutionId, 'execution-2');
});

test('resumes a diagnosis submission persisted before an interruption', async () => {
  const current = session('diagnose');
  current.state.steps.diagnose = { status: 'running' };
  current.state.diagnosisAttemptKey = 'coding-demo-demo_1-recovery';
  current.state.diagnosisForce = true;
  current.state.diagnosisExecutionId = 'execution-1';
  current.runs = [run('round1', { executionId: 'execution-1', status: 'succeeded' })];
  const h = harness(current);
  await h.service.refresh(context, 'demo_1');
  assert.equal(h.submitCalls.length, 1);
  assert.deepEqual(h.submitCalls[0].slice(0, 3), [context, 'execution-1',
    { force: true, key: 'coding-demo-demo_1-recovery' }]);
  assert.equal(h.stored().state.steps.diagnose?.status, 'running');
});

test('ignores a late diagnosis receipt for a superseded round1 execution', async () => {
  const current = session('diagnose');
  current.state.steps.diagnose = { status: 'running' };
  current.state.diagnosisAttemptKey = 'coding-demo-demo_1-old';
  current.state.diagnosisExecutionId = 'execution-1';
  current.runs = [run('round1', { executionId: 'execution-1', status: 'succeeded' })];
  let release: (value: unknown) => void = () => undefined;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness(current, { diagnosis: { getDebug: () => gate } });
  const pending = h.service.refresh(context, 'demo_1');
  await new Promise(resolve => setImmediate(resolve));
  // A rerun starts a new attempt while the old refresh is waiting for the report.
  const newer = structuredClone(h.stored());
  newer.state = { ...newer.state, diagnosisAttemptKey: 'coding-demo-demo_1-new', diagnosisExecutionId: 'execution-2' };
  newer.runs = [run('round1', { executionId: 'execution-2', status: 'succeeded' })];
  h.set(newer);
  release({ row: { status: 'completed' },
    report: { generatedAt: now, findings: [{ id: 'finding', severity: 'high', summary: 'old report' }] } });
  await pending;
  const saved = h.stored();
  assert.equal(saved.state.steps.diagnose?.status, 'running');
  assert.equal(saved.state.diagnosisAttemptKey, 'coding-demo-demo_1-new');
  assert.equal(saved.state.diagnosisExecutionId, 'execution-2');
  assert.equal(saved.state.diagnosisRunId, undefined);
});
