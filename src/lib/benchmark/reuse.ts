/* SPDX-License-Identifier: Apache-2.0 */

import { z } from 'zod'
import { ReliabilityError } from '@/lib/reliability/client-registry'
import { readSavedOptions } from '@/lib/engine/experiment/runtime-options'

const object = z.record(z.string(), z.unknown())
const snapshotSchema = z.object({
  datasetId: z.string().min(1),
  agentEvalDatasetId: z.string().min(1),
  datasetContentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  clientId: z.string().min(1),
  caseIds: z.array(z.string().min(1)).min(1),
  runConfig: z.object({
    platform: z.string().min(1),
    agent: z.string().min(1),
    model: z.string().min(1),
    agentOptions: z.unknown().optional(),
    executionProfile: z.object({ definitionDigest: z.string().optional() }).optional(),
    harborAgentTimeoutOverrideSeconds: z.number().int().positive().optional(),
    executionConcurrency: z.number().int().positive().default(1),
    reliability: z.object({
      classes: z.array(z.string().min(1)).min(1),
      conditions: object.optional(),
    }).optional(),
  }),
  coreAssets: z.object({ schemaVersion: z.literal(1), evaluators: object, releases: object }),
})

/** Restore a frozen Benchmark selection, collapsing reliability trials to dataset cases. */
export function readBenchmarkReuseConfig(snapshot: Record<string, unknown>, activeCases: unknown) {
  const incomplete = () => new ReliabilityError(
    'SOURCE_ENVIRONMENT_INCOMPLETE',
    '原实验缺少可确认的 Benchmark 配置，请使用“复用评测配置”重新确认。',
    409,
  )
  const config = object.safeParse(snapshot.runConfig)
  if (snapshot.submissionSource === 'imported' || (config.success && config.data.submissionSource === 'imported')) {
    throw new ReliabilityError('IMPORTED_EXPERIMENT', '历史导入提交实验不支持同配置运行', 409)
  }
  const parsed = snapshotSchema.safeParse(snapshot)
  if (!parsed.success || !Array.isArray(activeCases) || !activeCases.length) throw incomplete()
  const { caseIds, runConfig, ...frozen } = parsed.data
  const activeIds = activeCases.map(item => item?.benchmarkDatasetCaseId)
  const hasLegacyCases = activeIds.every(id => id == null)
    && (runConfig.reliability !== undefined || activeIds.length === caseIds.length)
  const selected = hasLegacyCases ? caseIds : activeIds.filter((id): id is string => typeof id === 'string')
  const unique = [...new Set(selected)]
  const frozenIds = new Set(caseIds)
  if ((!hasLegacyCases && selected.length !== activeIds.length)
    || (!runConfig.reliability && unique.length !== selected.length)
    || unique.some(id => !frozenIds.has(id))) throw incomplete()
  const savedOptions = readSavedOptions(runConfig.agentOptions)
  const hasEmptyOpenCodeOptions = runConfig.platform === 'opencode' && savedOptions && Object.keys(savedOptions.values).length === 0
  return {
    ...frozen,
    caseIds: unique,
    runConfig: {
      platform: runConfig.platform,
      agent: runConfig.agent,
      model: runConfig.model,
      agentOptions: hasEmptyOpenCodeOptions ? undefined : savedOptions,
      executionProfileDigest: runConfig.executionProfile?.definitionDigest,
      agentTimeoutSeconds: runConfig.harborAgentTimeoutOverrideSeconds,
      executionConcurrency: runConfig.executionConcurrency,
      ...(runConfig.reliability ? {
        reliability: {
          classes: runConfig.reliability.classes,
          conditions: runConfig.reliability.conditions ? Object.keys(runConfig.reliability.conditions) : undefined,
        },
      } : {}),
    },
  }
}

export function assertBenchmarkReuseDataset(currentHash: string, savedHash: string) {
  if (currentHash !== savedHash) {
    throw new ReliabilityError('BENCHMARK_DATASET_CHANGED', '原实验的数据集版本已变化，请使用“复用评测配置”重新确认。', 409)
  }
}
