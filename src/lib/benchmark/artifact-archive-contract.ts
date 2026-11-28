// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

export const ARTIFACT_ARCHIVE_LIMITS = {
  expandedBytes: 10 * 1024 * 1024,
  files: 200,
  previewBytes: 1024 * 1024,
} as const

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
