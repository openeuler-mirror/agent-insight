import { createHash } from 'node:crypto'
import { controllerHeaders } from '../storage-core/controller'
import { requestCore } from '../storage-core/server'

export const presetDatasetId = (name: string) =>
  'bp_' + createHash('sha256').update(name).digest('hex')

interface PresetSummary {
  id: string
  contentHash: string
  caseCount: number
  source: Record<string, unknown>
}

async function catalogRequest<T>(request: Record<string, unknown>): Promise<T> {
  const body = JSON.stringify(request)
  const producer = { principal: 'platform-presets', workspace: 'platform-presets' }
  const headers = await controllerHeaders(producer, body, 'benchmark-presets/v1')
  const { data } = await requestCore('/v1/compat/benchmarks?catalog=platform', {
    method: 'POST', body, headers, timeoutMs: 120_000,
  }, fetch)
  if (!Object.hasOwn(data, 'value')) throw new Error('Storage Core 未返回预置题集登记结果')
  return data.value as T
}

export function readHarborPreset(name: string) {
  return catalogRequest<PresetSummary | null>({ action: 'lookup', name })
}

export function registerHarborPreset(preset: Record<string, unknown>) {
  return catalogRequest<PresetSummary & { reused: boolean }>({ action: 'register', preset })
}
