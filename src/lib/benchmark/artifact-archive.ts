// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

import AdmZip from 'adm-zip'
import { inflateRawSync } from 'node:zlib'
import { ARTIFACT_ARCHIVE_LIMITS, type ArtifactArchiveListing } from './artifact-archive-contract'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'

function invalid(message: string): never {
  throw new BenchmarkProtocolError('ARTIFACT_ARCHIVE_INVALID', message, 422)
}

function archiveIndex(bytes: Buffer) {
  const entries = new AdmZip(bytes).getEntries()
  const files = entries.filter(entry => !entry.isDirectory)
  if (files.length > ARTIFACT_ARCHIVE_LIMITS.files || entries.length > 600) {
    throw new BenchmarkProtocolError('ARTIFACT_ARCHIVE_LIMIT', '归档超过 200 个文件，仅提供压缩包下载', 413)
  }
  let totalBytes = 0
  const names = new Set<string>()
  for (const entry of entries) {
    const name = entry.entryName
    const segments = (entry.isDirectory ? name.slice(0, -1) : name).split('/')
    if (!name || name.includes('\\') || /[\x00-\x1f\x7f]/.test(name) || segments.some(part => !part || part === '.' || part === '..')
      || /^[a-z]:/i.test(name) || names.has(name) || ((entry.attr >>> 16) & 0xf000) === 0xa000
      || entry.header.flags & 1 || ![0, 8].includes(entry.header.method)) {
      invalid('归档包含不支持的文件或路径，仅提供压缩包下载')
    }
    names.add(name)
    totalBytes += entry.header.size
    if (totalBytes > ARTIFACT_ARCHIVE_LIMITS.expandedBytes) {
      throw new BenchmarkProtocolError('ARTIFACT_ARCHIVE_LIMIT', '归档解压后超过 10 MiB，仅提供压缩包下载', 413)
    }
  }
  return { files, totalBytes }
}

function readEntry(entry: AdmZip.IZipEntry): Buffer {
  const compressed = entry.getCompressedData()
  const data = entry.header.method === 0 ? compressed : inflateRawSync(compressed, {
    maxOutputLength: Math.max(1, entry.header.size),
  })
  if (data.byteLength !== entry.header.size) invalid('归档成员大小校验失败')
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  if (((crc ^ 0xffffffff) >>> 0) !== entry.header.crc) invalid('归档成员内容校验失败')
  return data
}

function mediaType(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  return ({ json: 'application/json', jsonl: 'application/x-ndjson', patch: 'text/x-diff', diff: 'text/x-diff',
    txt: 'text/plain', log: 'text/plain', sh: 'text/plain', py: 'text/plain', toml: 'text/plain', yaml: 'text/plain',
    yml: 'text/plain', csv: 'text/csv', md: 'text/markdown', html: 'text/html', png: 'image/png', jpg: 'image/jpeg',
    jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', zip: 'application/zip',
  } as Record<string, string>)[ext] || 'application/octet-stream'
}

export function listArtifactArchive(bytes: Buffer): ArtifactArchiveListing {
  try {
    const { files, totalBytes } = archiveIndex(bytes)
    const manifest = files.find(entry => entry.entryName === 'submission/artifacts/manifest.json')
    const harbor = manifest && files.some(entry => entry.entryName === 'run.json')
      && files.some(entry => entry.entryName === 'submission/result.json')
    let collected: Array<{ destination: string; type: string }> = []
    if (harbor && manifest.header.size <= ARTIFACT_ARCHIVE_LIMITS.previewBytes) {
      const parsed: unknown = JSON.parse(readEntry(manifest).toString('utf8'))
      if (!Array.isArray(parsed)) invalid('归档文件清单格式不正确')
      collected = parsed.filter(item => item && typeof item.destination === 'string' && ['file', 'directory'].includes(item.type))
    }
    return { expanded: true, totalBytes, files: files.map(entry => {
      const path = entry.entryName
      const submission = !harbor || collected.some(item => {
        const target = `submission/${item.destination.replace(/\/$/, '')}`
        return path === target || (item.type === 'directory' && path.startsWith(`${target}/`))
      })
      return { path, name: harbor ? path.replace(submission ? /^submission\/artifacts\// : /^submission\//, '') : path,
        sizeBytes: entry.header.size, mediaType: mediaType(path), group: submission ? 'submission' : 'record' }
    }) }
  } catch (error) {
    return { expanded: false, reason: error instanceof BenchmarkProtocolError ? error.message : '归档无法在线展开，仅提供压缩包下载' }
  }
}

export function readArtifactArchiveEntry(bytes: Buffer, member: string, preview = false) {
  let index: ReturnType<typeof archiveIndex>
  try { index = archiveIndex(bytes) } catch (error) {
    if (error instanceof BenchmarkProtocolError) throw error
    invalid('归档无法在线展开')
  }
  const entry = index.files.find(item => item.entryName === member)
  if (!entry) throw new BenchmarkProtocolError('ARTIFACT_ENTRY_NOT_FOUND', '归档中不存在该文件', 404)
  if (preview && entry.header.size > ARTIFACT_ARCHIVE_LIMITS.previewBytes) {
    throw new BenchmarkProtocolError('ARTIFACT_PREVIEW_LIMIT', '文件超过 1 MiB，请下载后查看', 413)
  }
  try { return { bytes: readEntry(entry), mediaType: mediaType(member), name: member.split('/').pop()! } } catch (error) {
    if (error instanceof BenchmarkProtocolError) throw error
    invalid('归档成员内容校验失败')
  }
}
