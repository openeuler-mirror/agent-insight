// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import verifiedIds from './swe-bench-verified-ids.json'

const verifiedKey = 'swe-bench/swe-bench-verified'
const officialIds = new Set(verifiedIds)

export function verifiedDatasetKey(cases: { taskId: string; benchmarkKey?: string }[], hub?: string) {
  if (hub) return hub.split('@')[0] === verifiedKey ? verifiedKey : undefined
  const declared = cases.some(row => row.benchmarkKey === verifiedKey)
  if (!declared && (cases.length !== officialIds.size || cases.some(row => row.benchmarkKey))) return undefined
  const ids = new Set(cases.map(row => row.taskId.replace(/^swe-bench\//, '')))
  const valid = ids.size === cases.length && [...ids].every(id => officialIds.has(id))
  if (declared && (!valid || !cases.every(row => row.benchmarkKey === verifiedKey))) {
    throw new Error('Verified 子集中的每道题都须声明相同的 benchmarkKey，并使用官方 Verified 题号')
  }
  return valid ? verifiedKey : undefined
}

export async function datasetMirrorArgs(dataset: { id: string; sourceJson: string; caseCount: number }) {
  const source = JSON.parse(dataset.sourceJson)
  if (typeof source.hub === 'string' && source.hub) return ['--hub', source.hub]
  if (source.benchmarkKey === verifiedKey) return ['--benchmark-key', verifiedKey]
  if (source.kind !== 'harbor-directory' || dataset.caseCount !== officialIds.size) return []
  const { prisma } = await import('@/lib/storage/prisma')
  const rows: { externalCaseId: string }[] = await prisma.benchmarkDatasetCase.findMany({
    where: { datasetId: dataset.id }, select: { externalCaseId: true },
  })
  if (!verifiedDatasetKey(rows.map(row => ({ taskId: row.externalCaseId })))) return []
  await prisma.benchmarkDataset.updateMany({
    where: { id: dataset.id, sourceJson: dataset.sourceJson },
    data: { sourceJson: JSON.stringify({ ...source, benchmarkKey: verifiedKey }) },
  })
  return ['--benchmark-key', verifiedKey]
}
