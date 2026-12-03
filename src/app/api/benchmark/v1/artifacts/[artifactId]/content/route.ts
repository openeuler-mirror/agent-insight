import {withCoreExperiments,requireCoreExperimentContext} from '@/lib/storage-core/experiments'
import {coreBenchmarkCallbackContext,coreBenchmarkArtifactResponse} from '@/lib/benchmark/core-public-callback'
import {benchmarkCallbackRpc} from '@/lib/benchmark/core-store'
import {harborCommand,harborJobTaskArchive} from '@/lib/benchmark/harbor-command'
import {authenticateDevice, ReliabilityError} from '@/lib/reliability/client-registry'
import {createHash} from 'node:crypto'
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


import { benchmarkErrorResponse } from '@/lib/benchmark/api-error'
import { readBenchmarkRunArtifact } from '@/lib/benchmark/experiment-result-service'
import { benchmarkEvidenceArchiveResponse, extractBenchmarkVerifierArchive, listArtifactArchive, readArtifactArchiveEntry } from '@/lib/benchmark/artifact-archive'
import { BENCHMARK_EVIDENCE_ARCHIVE_VIEW } from '@/lib/benchmark/artifact-archive-contract'
import { BenchmarkProtocolError } from '../../../../../../../../packages/benchmark-protocol/src/errors'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: Promise<{ artifactId: string }> }) {
  try {
    const { artifactId } = await params
    const url = new URL(req.url)
    const view = url.searchParams.get('view')
    if (view === 'harbor-task' || view === 'harbor-job-tasks') {
      const harborJobId = req.headers.get('x-agent-insight-harbor-job')?.trim()
      if (!harborJobId) throw new BenchmarkProtocolError('HARBOR_JOB_REQUIRED', '缺少 Harbor Job 标识', 400)
      const device = await authenticateDevice(req)
      const context = coreBenchmarkCallbackContext(req, device.clientId, device.user)
      if (view === 'harbor-job-tasks') {
        const tasks = await benchmarkCallbackRpc<unknown[]>(
          { ...context, harborJobId }, 'harbor_job_tasks', { job_id: artifactId },
        )
        return new Response(harborJobTaskArchive(tasks, req.signal), { headers: {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="harbor-task-bundles.zip"',
          'cache-control': 'private, no-store',
        } })
      }
      const task = await benchmarkCallbackRpc<{
        runId: string; datasetVersion: string; taskId: string; publicHash: string
        agent: string; model: string; hub?: string; benchmarkKey?: string
      }>({ ...context, harborJobId }, 'harbor_job_task', { job_id: artifactId })
      const { bundle } = await harborCommand(['dispatch-bundle', '--dataset-version', task.datasetVersion,
        '--task', task.taskId, '--agent', task.agent, '--model', task.model, '--run-id', task.runId,
        '--public-hash', task.publicHash, ...(task.hub ? ['--hub', task.hub] : []),
        ...(task.benchmarkKey ? ['--benchmark-key', task.benchmarkKey] : []),
      ], req.signal)
      const bytes = Buffer.from(bundle, 'base64')
      return coreBenchmarkArtifactResponse({
        name: 'task.zip', mediaType: 'application/zip', bytes,
        sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      })
    }
    const callback = req.headers.has('x-agent-insight-callback-token')
    if (callback) {
      const jobId = req.headers.get('x-agent-insight-evaluation-id')?.trim()
      if (!jobId) throw new BenchmarkProtocolError('EVALUATION_ID_MISSING', '缺少评测 Run 标识', 400)
      const artifact = await benchmarkCallbackRpc<{ name: string; media_type: string; sha256: string; bytes_base64: string }>(
        coreBenchmarkCallbackContext(req), 'artifact_read', { job_id: jobId, artifact_id: artifactId },
      )
      return coreBenchmarkArtifactResponse({
        name: artifact.name, mediaType: artifact.media_type, sha256: artifact.sha256,
        bytes: Buffer.from(artifact.bytes_base64, 'base64'),
      })
    }

    return await withCoreExperiments(req, async () => {
      const user = requireCoreExperimentContext().actor.username
      const artifact = await readBenchmarkRunArtifact({ artifactId, user })
      if (url.searchParams.get('view') === BENCHMARK_EVIDENCE_ARCHIVE_VIEW) {
        return benchmarkEvidenceArchiveResponse(await extractBenchmarkVerifierArchive(artifact.bytes))
      }
      if (url.searchParams.get('view') === 'entries') {
        return Response.json(listArtifactArchive(artifact.bytes), { headers: { 'cache-control': 'private, no-store' } })
      }
      const entry = url.searchParams.get('entry')
      if (entry !== null) {
        const member = readArtifactArchiveEntry(artifact.bytes, entry, url.searchParams.get('preview') === '1')
        return new Response(new Blob([new Uint8Array(member.bytes)]), { headers: {
          'content-type': member.mediaType,
          'content-length': String(member.bytes.byteLength),
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(member.name)}`,
          'cache-control': 'private, no-store',
        } })
      }
      return coreBenchmarkArtifactResponse(artifact)
    })
  } catch (error) {
    if (error instanceof ReliabilityError) error = new BenchmarkProtocolError(error.code, error.message, error.status)
    return benchmarkErrorResponse(error, 'benchmark/artifacts/content')
  }
}
