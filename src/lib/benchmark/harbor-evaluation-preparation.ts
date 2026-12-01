/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fingerprintJson } from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { prisma } from '@/lib/storage/prisma'

function storedArtifactPath(storagePath: string): string {
  if (path.isAbsolute(storagePath)) {
    throw new BenchmarkProtocolError('ARTIFACT_STORAGE_PATH_INVALID', 'Artifact 存储路径不合法', 500)
  }
  const root = path.resolve(resolveAgentInsightDataPath())
  const resolved = path.resolve(root, storagePath)
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new BenchmarkProtocolError('ARTIFACT_STORAGE_PATH_INVALID', 'Artifact 存储路径越界', 500)
  }
  return resolved
}

export function benchmarkArtifactAbsolutePath(storagePath: string): string {
  return storedArtifactPath(storagePath)
}

function evaluationRecord(runId: string, artifact: { id: string; sha256: string }, attemptNo: number) {
  const request = { runId, artifactId: artifact.id, sha256: artifact.sha256 }
  return {
    id: `veval_${randomUUID().replaceAll('-', '')}`, caseRunId: runId, attemptNo,
    status: 'queued', adapterKey: 'harbor', evaluatorKey: 'harbor',
    requestJson: JSON.stringify(request), requestDigest: fingerprintJson(request), callbackBaseUrl: '', timeoutSeconds: 3600,
  }
}

export async function prepareBenchmarkEvaluation(runId: string) {
  const run = await prisma.benchmarkCaseRun.findUnique({ where: { id: runId }, include: { artifacts: true } })
  if (!run || run.adapterKey !== 'harbor') throw new BenchmarkProtocolError('HARBOR_RUN_REQUIRED', '找不到 Harbor 作答记录', 404)
  const existing = await prisma.benchmarkEvaluation.findFirst({ where: { caseRunId: runId, attemptNo: 1 } })
  if (existing) return { evaluationRunId: existing.id, status: existing.status, created: false }
  const artifact = run.artifacts.find((item: { name: string }) => item.name === 'answer.zip')
  if (!artifact || run.status !== 'submitted') throw new BenchmarkProtocolError('SUBMISSION_MISSING', '作答包尚未接收', 409)
  const data = evaluationRecord(runId, artifact, 1)
  const record = await prisma.benchmarkEvaluation.upsert({ where: { caseRunId_attemptNo: { caseRunId: runId, attemptNo: 1 } }, create: data, update: {} })
  return { evaluationRunId: record.id, status: record.status, created: record.id === data.id }
}
