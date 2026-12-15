import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { readWorkBuddyLocalTrace } from '../../../extensions/observation/agent-runtimes/workbuddy/local-trace';
import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { deviceIdPattern } from '../src/communication/device-request';

async function run() {
  const { values } = parseArgs({ options: {
    'trace-file': { type: 'string' },
    'session-id': { type: 'string' },
    'include-content': { type: 'boolean', default: false },
  } });
  const origin = URL.parse(process.env.AGENT_INSIGHT_PLATFORM_URL ?? '');
  const token = process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? '';
  const project = deploymentProjectId(process.env.PROJECT_ID);
  const local = origin && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname);
  const sessionId = values['session-id'];
  if (!origin || (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) ||
    origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' ||
    !deviceIdPattern.test(project) || !/^[!-~]{24,512}$/.test(token) || !values['trace-file'] ||
    (sessionId !== undefined && !deviceIdPattern.test(sessionId))) {
    throw new Error('WORKBUDDY_EXPORT_CONFIGURATION_INVALID');
  }
  const { traceId, payload } = await readWorkBuddyLocalTrace(values['trace-file'], {
    sessionId, includeContent: values['include-content'],
  });
  const body = JSON.stringify(payload);
  const response = await fetch(origin.origin + '/v1/projects/' + project + '/observation/otlp/v1/traces', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      'Idempotency-Key': createHash('sha256').update(body).digest('hex'),
    },
  });
  if (!response.ok) {
    const code = response.headers.get('X-Error-Code');
    const errorId = response.headers.get('X-Error-Id');
    throw new Error(['WORKBUDDY_EXPORT_REJECTED', response.status, code, errorId].filter(Boolean).join(' '));
  }
  await response.arrayBuffer();
  process.stdout.write(JSON.stringify({ traceId }) + '\n');
}

void run().catch((failure: unknown) => {
  const message = failure instanceof Error && /^WORKBUDDY_[A-Z_]+(?: [\w-]+)*$/.test(failure.message)
    ? failure.message : 'WORKBUDDY_EXPORT_FAILED';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
