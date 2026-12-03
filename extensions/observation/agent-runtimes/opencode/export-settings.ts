import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deploymentProjectId } from '../../../../packages/core/foundation/common/context/deployment-project';

export function openCodeExportSettings(env: Record<string, string | undefined>, home: string) {
  const project = deploymentProjectId(env.PROJECT_ID);
  const token = env.AGENT_INSIGHT_CAPTURE_TOKEN || env.AGENT_INSIGHT_API_KEY;
  if (!/^[\w-]{1,128}$/.test(project) || !token || !env.AGENT_INSIGHT_PLATFORM_URL) return;
  let endpoint: URL;
  try { endpoint = new URL(env.AGENT_INSIGHT_PLATFORM_URL); } catch { return; }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') return;
  if (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname))) return;
  const scope = createHash('sha256').update(JSON.stringify([endpoint.origin, project, token])).digest('hex').slice(0, 24);
  const directory = join(home, 'opencode-otlp', scope);
  endpoint.pathname = '/v1/projects/' + project + '/observation/otlp/v1/traces';
  return { project, token, endpoint, directory, spool: join(directory, 'events') };
}
