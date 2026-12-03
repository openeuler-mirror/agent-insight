import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function configureHermes(source, manifest, license) {
  const input = process.env.AGENT_INSIGHT_OTLP_TRACES_URL;
  const endpoint = input && URL.canParse(input) ? new URL(input) : undefined;
  const origin = process.env.AGENT_INSIGHT_PLATFORM_URL;
  const credential = process.env.AGENT_INSIGHT_CAPTURE_TOKEN || process.env.AGENT_INSIGHT_API_KEY;
  const loopback = endpoint && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (!endpoint || !/^\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/otlp\/v1\/traces$/.test(endpoint.pathname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) ||
      (origin && (!URL.canParse(origin) || endpoint.origin !== new URL(origin).origin))) {
    throw new Error('Provide the full project OTLP Trace endpoint supplied by the Agent Insight installer.');
  }
  if (!credential || !/^[A-Za-z0-9._~+/-]+=*$/.test(credential)) {
    throw new Error('The Agent Insight capture credential is missing or invalid.');
  }

  const home = homedir();
  const insight = resolve(process.env.AGENT_INSIGHT_HOME || join(home, '.agent-insight'));
  const directory = join(resolve(process.env.HERMES_HOME || join(home, '.hermes')), 'plugins', 'agent_insight_hermes');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function save(name, content, mode = 0o644) {
    const target = join(directory, name);
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, content, { mode, flag: 'wx' });
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  save('__init__.py', Buffer.from(source, 'base64'));
  save('plugin.yaml', Buffer.from(manifest, 'base64'));
  save('LICENSE', Buffer.from(license, 'base64'));
  save('capture.json', JSON.stringify({ endpoint: endpoint.href, api_key: credential, insight_home: insight }) + '\n', 0o600);
}
