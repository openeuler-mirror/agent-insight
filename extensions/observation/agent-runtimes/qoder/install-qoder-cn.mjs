import { installQoderCollector } from './qoder_setup.mjs';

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
if (!credential || !/^[A-Za-z0-9._~+/-]+=*$/.test(credential)) throw new Error('The Agent Insight capture credential is missing or invalid.');

installQoderCollector({ scope: 'user', product: 'cli', isolatedCapture: true, host: endpoint.href, apiKey: credential });
process.stdout.write('Qoder CN CLI collector installed. Restart the terminal and Qoder CN CLI to start reporting.\n');
