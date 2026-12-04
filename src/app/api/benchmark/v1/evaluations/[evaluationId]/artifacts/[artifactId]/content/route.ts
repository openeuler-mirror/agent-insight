import {withCoreExperiments,requireCoreExperimentContext} from '@/lib/storage-core/experiments'
import {coreBenchmarkArtifactResponse} from '@/lib/benchmark/core-public-callback'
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
import { readBenchmarkEvaluationArtifact, readBenchmarkEvaluationEvidenceArchive } from '@/lib/benchmark/experiment-result-service'
import { benchmarkEvidenceArchiveResponse } from '@/lib/benchmark/artifact-archive'
import { BENCHMARK_EVIDENCE_ARCHIVE_VIEW } from '@/lib/benchmark/artifact-archive-contract'
import { BenchmarkProtocolError } from '../../../../../../../../../../packages/benchmark-protocol/src/errors'

export const dynamic = 'force-dynamic'

export async function GET(
  req: Request,
  { params }: { params: Promise<{ evaluationId: string; artifactId: string }> },
) {
  try {
    const { evaluationId, artifactId } = await params
    return await withCoreExperiments(req, async () => {
      const user = requireCoreExperimentContext().actor.username
      const query = new URL(req.url).searchParams
      if (query.get('view') === BENCHMARK_EVIDENCE_ARCHIVE_VIEW) {
        const experimentId = query.get('experimentId')
        if (!experimentId) throw new BenchmarkProtocolError('EXPERIMENT_REQUIRED', '缺少实验标识', 400)
        return benchmarkEvidenceArchiveResponse(await readBenchmarkEvaluationEvidenceArchive({
          experimentId, evaluationId, artifactId, user,
        }))
      }
      return coreBenchmarkArtifactResponse(await readBenchmarkEvaluationArtifact({ evaluationId, artifactId, user }))
    })
  } catch (error) {
    return benchmarkErrorResponse(error, 'benchmark/evaluations/artifacts/content')
  }
}
