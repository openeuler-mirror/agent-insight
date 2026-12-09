import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createOpenClawSessionTrace } from '../../../extensions/observation/agent-runtimes/openclaw/openclaw-session-trace';
import { deviceIdPattern } from '../src/communication/device-request';
import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';

async function run() {
  const { values } = parseArgs({ options: {
    'state-dir': { type: 'string' },
    'session-key': { type: 'string' },
    'include-content': { type: 'boolean', default: false },
  } });
  const origin = URL.parse(process.env.AGENT_INSIGHT_PLATFORM_URL ?? '');
  const token = process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? '';
  const project = deploymentProjectId(process.env.PROJECT_ID);
  const local = origin && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname);
  if (!origin || (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) ||
      origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' ||
      !deviceIdPattern.test(project) || !/^[!-~]{24,512}$/.test(token) || !values['session-key']) {
    throw new Error('OPENCLAW_EXPORT_CONFIGURATION_INVALID');
  }

  const state = values['state-dir'] ?? process.env.OPENCLAW_STATE_DIR ?? join(homedir(), '.openclaw');
  const { traceId, payload } = await createOpenClawSessionTrace(state, values['session-key'], values['include-content']);
  const url = origin.origin + '/v1/projects/' + project + '/observation/otlp/v1/traces';
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const lookup = response.headers.get('X-Error-Id');
    const code = response.headers.get('X-Error-Code');
    throw new Error(['OPENCLAW_EXPORT_REJECTED', response.status, code, lookup].filter(Boolean).join(' '));
  }
  await response.arrayBuffer();
  process.stdout.write(JSON.stringify({ traceId }) + '\n');
}

void run().catch((error: unknown) => {
  const message = error instanceof Error && /^OPENCLAW_[A-Z_]+(?: [\w-]+)*$/.test(error.message)
    ? error.message : 'OPENCLAW_EXPORT_FAILED';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
