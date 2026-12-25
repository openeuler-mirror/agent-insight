import { createBenchmarkEvaluatorBridge } from '../controllers/evaluation/benchmark-evaluator';
import { randomUUID } from 'node:crypto';
import { createBenchmarkEvaluatorCommand } from '../../../../packages/core/evaluation/adapters/benchmark-evaluator-command';
import { ApplicationError, createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogger } from '../../../../packages/core/foundation/common/logging/runtime';
import { positiveInt, required, loggingConfig } from './config';

const instanceId = process.env.API_INSTANCE_ID ?? randomUUID();
const reporter = createErrorReporter(createLogger(loggingConfig()));

function reportStartup(error: unknown, code: string) {
  const safeCode = error instanceof Error && /^BENCHMARK_EVALUATOR_[A-Z_]+$/.test(error.message) ? error.message : code;
  reporter.capture(new ApplicationError({ code: safeCode, category: 'internal',
    safeMessage: 'Benchmark scorer could not start.', retryable: false }, { cause: error }),
  { module: 'benchmark-evaluator', instanceId, requestId: randomUUID() });
  process.exitCode = 1;
}

async function main() {
  const token = required('BENCHMARK_EVALUATOR_ADMISSION_TOKEN');
  const scorer = await createBenchmarkEvaluatorCommand({
    evaluatorKey: required('BENCHMARK_EVALUATOR_KEY'),
    platformUrl: required('BENCHMARK_PLATFORM_URL'),
    binary: required('BENCHMARK_EVALUATOR_BINARY'),
    stateDirectory: required('BENCHMARK_EVALUATOR_STATE_DIRECTORY'),
  }, reporter, instanceId);
  const server = createBenchmarkEvaluatorBridge(scorer, { token, reporter, instanceId });
  server.once('error', error => {
    scorer.stop();
    reportStartup(error, 'BENCHMARK_EVALUATOR_LISTEN_FAILED');
  });
  server.listen(positiveInt('BENCHMARK_EVALUATOR_PORT', 8094, 1, 65_535), process.env.BENCHMARK_EVALUATOR_HOST ?? '127.0.0.1');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { server.close(); server.closeAllConnections(); });
  }
}

void main().catch(error => reportStartup(error, 'BENCHMARK_EVALUATOR_STARTUP_FAILED'));
