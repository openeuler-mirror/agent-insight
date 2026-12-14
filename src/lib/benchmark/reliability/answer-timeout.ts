// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ReliabilityEvidence } from '../../../../packages/benchmark-protocol/src/contracts'
import { resolveAgentInsightDataPath } from '@/lib/env'

type HookEvent = {
  hook?: string
  contract?: string
  run_id?: string
  payload?: { pid?: number; stopped?: unknown }
}

/** Verify that the answer watchdog stopped the OpenCode process for this Harbor Trial. */
function watchdogStoppedTrial(log: string, trialName: string): boolean {
  const events = log.split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as HookEvent | null)
  const ready = events[0]
  const pid = ready?.payload?.pid
  if (ready?.hook !== 'bridge.ready' || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return false
  if (!events.every(event => event?.contract === 'agent-hook/v1' && event.run_id === trialName)) return false
  return events.some(event => event?.hook === 'watchdog.stopped' && event.payload?.pid === pid
    && Array.isArray(event.payload.stopped) && event.payload.stopped.includes(pid))
}

/**
 * Read the answer timeout from a received Harbor submission. Older evidence did
 * not distinguish an answer timeout from other incomplete runs.
 */
export async function resolveHarborAnswerTimeout(
  runId: string, evidence: ReliabilityEvidence | null,
): Promise<ReliabilityEvidence | null> {
  if (!evidence || evidence.condition !== 'normal' || evidence.complete
    || !Array.isArray(evidence.tools) || evidence.answerTimedOut !== undefined) return evidence

  const archive = resolveAgentInsightDataPath('harbor', 'runs', runId, 'received', 'submission')
  try {
    const trial = JSON.parse(await fs.readFile(path.join(archive, 'result.json'), 'utf8')) as {
      trial_name?: string
      exception_info?: { exception_type?: string }
    }
    if (trial.exception_info?.exception_type === 'AgentTimeoutError') return { ...evidence, answerTimedOut: true }
    const log = await fs.readFile(path.join(archive, 'reliability', 'hooks.jsonl'), 'utf8')
    const answerTimedOut = Boolean(trial.trial_name && watchdogStoppedTrial(log, trial.trial_name))
    return { ...evidence, answerTimedOut }
  } catch {
    return evidence
  }
}
