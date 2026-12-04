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

'use client';

import { useState } from 'react';
import { apiFetch } from '@/lib/client/api';
import {
  BENCHMARK_EVIDENCE_ARCHIVE_FILENAME,
  BENCHMARK_EVIDENCE_ARCHIVE_VIEW,
  isBenchmarkScoringArtifact,
} from '@/lib/benchmark/artifact-archive-contract';

export interface BenchmarkArtifactRef {
  artifactId?: string;
  name: string;
  kind: string;
  mediaType: string;
  sizeBytes: number;
  contentUrl: string;
  sha256?: string;
  evidenceSource?: string;
}

export function BenchmarkArtifactActions({
  user,
  experimentId,
  completed,
  submissions,
  evidence,
}: {
  user: string;
  experimentId: string;
  completed: boolean;
  submissions: BenchmarkArtifactRef[];
  evidence: BenchmarkArtifactRef[];
}) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const archive = completed ? submissions.find(file => file.name === 'answer.zip') : undefined;
  const scoringArtifact = evidence.find(isBenchmarkScoringArtifact);

  if (!archive && !scoringArtifact) return null;

  async function downloadEvidence() {
    setDownloading(true);
    setError('');
    const query = new URLSearchParams({ user, experimentId, view: BENCHMARK_EVIDENCE_ARCHIVE_VIEW });
    try {
      let response = archive ? await apiFetch(`${archive.contentUrl}?${query}`) : null;
      if (scoringArtifact && (!response || [404, 413, 422].includes(response.status))) {
        response = await apiFetch(`${scoringArtifact.contentUrl}?${query}`);
      }
      if (!response?.ok) {
        setError(response?.status === 404 ? '暂无评测证据。' : '无法下载评测证据，请重试。');
        return;
      }
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = BENCHMARK_EVIDENCE_ARCHIVE_FILENAME;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setError('无法下载评测证据，请重试。');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div>
      <button type="button" className="ai-btn-s" disabled={downloading} onClick={downloadEvidence}>
        {downloading ? '下载中…' : '下载评测证据（ZIP）'}
      </button>
      {error && <p role="alert" className="mt-2 text-xs text-foreground-secondary">{error}</p>}
    </div>
  );
}
