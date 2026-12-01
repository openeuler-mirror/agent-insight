// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BenchmarkEvaluationDispatchRequest } from '../../../packages/benchmark-protocol/src/evaluation-contracts'
import type { BenchmarkEvaluationCompletion } from '../../../packages/benchmark-protocol/src/evaluator-contracts'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { benchmarkCallbackRpc, type BenchmarkCallbackContext } from './core-store'
import { harborCommand } from './harbor-command'

type Grade = {
  runId: string
  rewards?: Record<string, number>
  failure?: { code: string; message: string }
}

export async function gradeHarborSubmission(
  request: BenchmarkEvaluationDispatchRequest, context: BenchmarkCallbackContext,
): Promise<BenchmarkEvaluationCompletion> {
  const jobId = request.runId
  const executionId = request.evaluationJob.executionRunId
  const answer = request.evaluationJob.artifacts.find(artifact => artifact.name === 'answer.zip')
  if (!answer) throw new Error('Harbor evaluation requires a frozen answer.zip artifact')
  const artifact = await benchmarkCallbackRpc<{ bytes_base64: string }>(context, 'artifact_read', {
    job_id: jobId, artifact_id: answer.artifactId,
  })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'insight-harbor-grade-'))
  const cleanup = { status: 'succeeded' } as const
  let grade: Grade
  try {
    const file = path.join(directory, answer.name)
    await fs.writeFile(file, Buffer.from(artifact.bytes_base64, 'base64'), { mode: 0o600 })
    grade = await harborCommand(['receive-bundle', file, executionId], AbortSignal.timeout(request.timeoutSeconds * 1000))
    if (grade.runId !== executionId || (!grade.failure && !grade.rewards)) throw new Error('作答包与派发 Run 不一致')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[benchmark/harbor] submission validation failed', executionId, message.split('\n').at(-1))
    return {
      status: 'failed', rawResult: null, evidenceArtifactIds: [], runtimeFacts: {}, cleanup,
      error: { code: 'HARBOR_RESULT_INVALID', message: '作答包核验失败，请检查客户端作答结果。', retryable: false },
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
  const evidenceArtifactIds: string[] = []
  if (!grade.failure || grade.failure.code === 'VERIFIER_DEPENDENCY_TIMEOUT') {
    const source = resolveAgentInsightDataPath('harbor', 'runs', executionId, 'received', 'submission', 'verifier')
    const entries = await fs.readdir(source, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || (grade.failure && entry.name !== 'test-stdout.txt')) continue
      const bytes = await fs.readFile(path.join(source, entry.name))
      const receipt = await benchmarkCallbackRpc<{ artifactId: string }>(context, 'artifact_put', {
        job_id: jobId, name: entry.name, kind: 'verifier',
        media_type: entry.name.endsWith('.json') ? 'application/json' : 'text/plain',
        expected_sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        bytes_base64: bytes.toString('base64'),
      })
      evidenceArtifactIds.push(receipt.artifactId)
    }
  }
  return grade.failure
    ? { status: 'failed', rawResult: null, evidenceArtifactIds, runtimeFacts: {}, cleanup, error: { ...grade.failure, retryable: true } }
    : { status: 'completed', rawResult: grade.rewards!, evidenceArtifactIds, runtimeFacts: {}, cleanup }
}
