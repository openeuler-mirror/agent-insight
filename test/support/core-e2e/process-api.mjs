// This test entry point alone replaces the Docker factory. Never fall back on Docker errors.
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';

const allowed = new Set([
  'preset-text-exact-match', 'preset-task-completion-no-ref', 'preset-ras-reliability-detection-recovery',
]);

export function checkProcessEvaluators(items) {
  if (!items.length || items.some(item => item.custom || !allowed.has(item.ref.key) || item.ref.version !== '1.0.0')) {
    throw new Error('Only the core E2E preset evaluators can run outside Docker');
  }
}

if (import.meta.main) {
  const { createTrialGradingSandbox } = await import('../../../extensions/evaluation/benchmarks/harbor/grading.ts');
  mock.module('../../../extensions/evaluation/benchmarks/harbor/grading.ts', {
    namedExports: { createHarborGradingSandbox: options => processSandbox(createTrialGradingSandbox, options) },
  });
  await import('../../../apps/server/src/bootstrap/http.ts');
}

function processSandbox(createTrialGradingSandbox, options) {
  const prepare = async () => 'e2e-process';
  const sandbox = createTrialGradingSandbox(options, {
    warmup: prepare, prepare,
    withTrial(image, signal, execute) {
      signal?.throwIfAborted();
      return execute({ image, script: fileURLToPath(new URL('./process_trial.py', import.meta.url)),
        args: [process.execPath, process.argv[2]] });
    },
  });
  return { ...sandbox, async grade(context, items, reader, source) {
    checkProcessEvaluators(items);
    return sandbox.grade(context, items, reader, source);
  } };
}
