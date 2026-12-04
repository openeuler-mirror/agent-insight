// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

export const ARTIFACT_ARCHIVE_LIMITS = {
  expandedBytes: 10 * 1024 * 1024,
  files: 200,
  previewBytes: 1024 * 1024,
} as const

export const BENCHMARK_EVIDENCE_ARCHIVE_VIEW = 'verifier-zip'
export const BENCHMARK_EVIDENCE_ARCHIVE_FILENAME = 'evaluation-evidence.zip'

export function isBenchmarkScoringArtifact(artifact: { kind: string; evidenceSource?: string }) {
  return artifact.evidenceSource !== 'platform' && (
    ['verifier', 'official-report', 'test-output'].includes(artifact.kind)
    || artifact.evidenceSource === 'official-file'
    || artifact.evidenceSource === 'official-return'
  )
}

export interface ArtifactArchiveFile {
  path: string
  name: string
  sizeBytes: number
  mediaType: string
  group: 'submission' | 'record'
}

export type ArtifactArchiveListing =
  | { expanded: true; files: ArtifactArchiveFile[]; totalBytes: number }
  | { expanded: false; reason: string }
