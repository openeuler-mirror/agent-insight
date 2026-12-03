import { createCollectorRelay } from '../src/communication/collector-relay';
import { createLogger } from '../../../packages/core/foundation/common/logging/runtime';
import { loggingConfig } from '../../../packages/core/foundation/common/logging/config';
import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';

const port = Number(process.env.OBSERVATION_RELAY_PORT ?? '4319');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('COLLECTOR_RELAY_CONFIGURATION_INVALID');

const logger = createLogger(loggingConfig());
const server = createCollectorRelay({
  origin: process.env.AGENT_INSIGHT_PLATFORM_URL ?? '',
  projectId: deploymentProjectId(process.env.PROJECT_ID),
  projectToken: process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? '',
  sourceToken: process.env.AGENT_INSIGHT_COLLECTOR_KEY ?? '',
  logger,
});
server.listen(port, '127.0.0.1', () => {
  process.stdout.write('Agent Insight collector relay is listening on http://127.0.0.1:' + port + '\n');
});
