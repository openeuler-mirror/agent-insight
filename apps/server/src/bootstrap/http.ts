import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { createErrorReporter, httpStatusForError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogger } from '../../../../packages/core/foundation/common/logging/runtime';
import { createClickHouseHttp } from '../../../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import { createPostgresWireRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/postgresql/session';
import { createDatasetTransactions } from '../../../../packages/core/evaluation/adapters/dataset-transactions';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createObservationProjection } from '../../../../packages/core/observation/adapters/clickhouse-projection';
import { createObservationTransactions } from '../../../../packages/core/observation/adapters/transactions';
import { createObservation } from '../../../../packages/core/observation/application/observation';
import { createBootstrapAccess } from '../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';
import { createObservationController } from '../controllers/observation';
import { createAccessController } from '../controllers/access';
import { createEvaluationController } from '../controllers/evaluation';
import { createProjectAccess, json } from '../http/project-request';
import { databaseConfig, loggingConfig, positiveInt, required } from './config';

const config = databaseConfig();
const projectId = required('OBS_PROJECT_ID');
const token = required('OBS_TOKEN');
if (!/^[a-zA-Z0-9_-]{1,128}$/.test(projectId) || !/^[!-~]{24,512}$/.test(token)) {
  throw new Error('Invalid observation project or credentials');
}
const instanceId = process.env.OBS_INSTANCE_ID ?? randomUUID();
const leaseMs = positiveInt('OBS_LEASE_MS', 20_000, 1_000, 300_000);
const logger = createLogger(loggingConfig());
const reporter = createErrorReporter(logger);
const runner = createPostgresWireRunner<WorkspaceContext>(config.databaseUrl);
const projector = createClickHouseHttp(config.clickhouseUrl, config.clickhouseDatabase, config.clickhouseCredentials);
const service = createObservation(createObservationTransactions(runner, projectId), createObservationProjection(projector),
  createFilesystemArtifactStore(required('OBS_ARTIFACT_DIRECTORY')), reporter, logger, instanceId, leaseMs);
const access = createBootstrapAccess({ projectId, token, principalId: 'observation-api' });
const authorize = createProjectAccess(access);
const accessController = createAccessController(access, authorize);
const evaluationController = createEvaluationController(createDatasetService(createDatasetTransactions(runner, projectId)), {
  authorize,
  evaluators: createBuiltinEvaluatorRegistry(),
  maxBodyBytes: positiveInt('EVALUATION_MAX_BODY_BYTES', 4 * 1024 ** 2, 1024, 64 * 1024 ** 2),
});
const observationController = createObservationController(service, {
  authorize,
  maxBodyBytes: positiveInt('OBS_MAX_BODY_BYTES', 32 * 1024 ** 2, 1024, 128 * 1024 ** 2),
});
const server = createServer((req, res) => {
  const requestId = randomUUID();
  let module = 'observation';
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://platform');
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { status: 'ok', instanceId });
    if (/^\/v1\/projects\/[^/]+\/access\//.test(url.pathname)) {
      module = 'project-auth';
      if (await accessController(req, res, url, requestId)) return;
    }
    if (/^\/v1\/projects\/[^/]+\/evaluation\//.test(url.pathname)) {
      module = 'evaluation';
      return evaluationController(req, res, url, requestId);
    }
    await observationController(req, res, url, requestId);
  })().catch(error => {
    const { category, response } = reporter.capture(error, { requestId, module, instanceId });
    if (!res.headersSent && !res.destroyed) json(res, httpStatusForError(category), response);
    else res.destroy();
  });
});
const port = positiveInt('OBS_PORT', 4310, 1, 65535);
server.listen(port, process.env.OBS_HOST ?? '127.0.0.1');

let running = true;
async function observe() {
  let nextFailureLogAt = 0;
  while (running) {
    const requestId = randomUUID();
    try {
      const worked = await service.workOnce({ projectId, workspaceId: projectId, principalId: 'observation-worker', requestId });
      if (!worked) await delay(120);
      nextFailureLogAt = 0;
    } catch (error) {
      if (Date.now() >= nextFailureLogAt) {
        reporter.capture(error, { requestId, module: 'observation-worker', instanceId });
        nextFailureLogAt = Date.now() + 10_000;
      }
      await delay(500);
    }
  }
}
const worker = observe();
function shutdown() {
  if (!running) return;
  running = false;
  server.close(() => { void worker.finally(() => runner.close()); });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
