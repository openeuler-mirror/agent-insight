import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export const connectionFile = 'trae-connection.json'
export const directoryFile = 'agent-insight-trae-directory.json'
export interface TraeConnection { endpoint: string; apiKey: string }
const tracePath = /\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/otlp\/v1\/traces$/u
const oldSnapshotPath = /\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/ingest\/upload$/u

export function resolveTraeHome(userHome: string, hooksDirectory: string, configured?: string) {
  if (configured) return resolve(configured.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[/\\]|$)/u, () => userHome))
  try {
    const saved = JSON.parse(readFileSync(join(hooksDirectory, directoryFile), 'utf8'))
    if (typeof saved?.directory === 'string' && isAbsolute(saved.directory)) return saved.directory
  } catch {}
  return join(userHome, '.agent-insight')
}

function safeUrl(input: string) {
  try {
    const url = new URL(input)
    if (url.username || url.password || url.search || url.hash || /[\u0000-\u0020\u007f]/u.test(input)) return
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return url
  } catch {}
}

export function nativeConnection(endpoint: unknown, apiKey: unknown): TraeConnection | undefined {
  if (typeof endpoint !== 'string' || typeof apiKey !== 'string' || !/^[!-~]{1,4096}$/u.test(apiKey)) return
  const url = safeUrl(endpoint)
  if (!url) return
  if (oldSnapshotPath.test(url.pathname)) url.pathname = url.pathname.replace(/\/ingest\/upload$/u, '/otlp/v1/traces')
  if (tracePath.test(url.pathname)) return { endpoint: url.href, apiKey }
}

export function setupConnection(environment: NodeJS.ProcessEnv) {
  const { AGENT_INSIGHT_OTLP_TRACES_URL: traces, AGENT_INSIGHT_PLATFORM_URL: platform,
    AGENT_INSIGHT_CAPTURE_TOKEN: capture, AGENT_INSIGHT_API_KEY: key } = environment
  const url = traces ? safeUrl(traces) : platform ? safeUrl(platform) : undefined
  if (!url) return
  if (traces && !tracePath.test(url.pathname)) return
  if (!traces) url.pathname = url.pathname.replace(/\/+$/u, '') + '/v1/projects/default/observation/otlp/v1/traces'
  return nativeConnection(url.href, capture || key)
}

export function loadTraeConnection(root: string): TraeConnection | null | undefined {
  try {
    const stored = JSON.parse(readFileSync(join(root, connectionFile), 'utf8'))
    return nativeConnection(stored?.endpoint, stored?.apiKey) ?? null
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null
  }
}

export function captureScope(connection: TraeConnection) {
  // The on-disk namespace must still resolve the same account's pre-upgrade queue.
  const identity = connection.endpoint.replace(/\/otlp\/v1\/traces$/u, '/ingest/upload')
  return createHash('sha256').update(identity + '\0' + connection.apiKey).digest('hex')
}

export function scopedSpool(root: string, connection: TraeConnection) {
  return join(root, 'otel_data', 'trae-native', captureScope(connection))
}
