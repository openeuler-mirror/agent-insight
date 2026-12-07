// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'
import test from 'node:test'
import { buildBenchmarkEvidenceArchive, extractBenchmarkVerifierArchive, listArtifactArchive, readArtifactArchiveEntry } from '../src/lib/benchmark/artifact-archive'
import { ARTIFACT_ARCHIVE_LIMITS } from '../src/lib/benchmark/artifact-archive-contract'

function archive(files: Record<string, string | Buffer>) {
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content))
  return zip.toBuffer()
}

test('the evidence ZIP includes only verifier files and retains original contents and paths', async () => {
  const output = await extractBenchmarkVerifierArchive(archive({
    'run.json': '{}',
    'submission/result.json': '{}',
    'submission/agent/trace.json': '{}',
    'submission/artifacts/answer.sql': 'select 1',
    'submission/verifier/reward.txt': '1\n',
    'submission/verifier/test-stdout.txt': '',
    'submission/verifier/测试/报告.json': '{"resolved":true}',
  }))
  const zip = new AdmZip(output)
  assert.deepEqual(zip.getEntries().map(entry => entry.entryName).sort(), [
    'verifier/reward.txt', 'verifier/test-stdout.txt', 'verifier/测试/报告.json',
  ])
  assert.equal(zip.readAsText('verifier/reward.txt'), '1\n')
  assert.equal(zip.readAsText('verifier/测试/报告.json'), '{"resolved":true}')
  assert.deepEqual(zip.readFile('verifier/test-stdout.txt'), Buffer.alloc(0))
  await assert.rejects(extractBenchmarkVerifierArchive(archive({ 'submission/result.json': '{}' })), { httpStatus: 404 })
})

test('packaging separately stored evidence preserves names and rejects ambiguous paths', async () => {
  const files = [{ name: 'details/report.json', sizeBytes: 2 }, { name: 'reward.txt', sizeBytes: 2 }]
  const zip = new AdmZip(await buildBenchmarkEvidenceArchive(files, file => Buffer.from(file.name === 'reward.txt' ? '0\n' : '{}')))
  assert.deepEqual(zip.getEntries().map(entry => entry.entryName), ['verifier/details/report.json', 'verifier/reward.txt'])
  for (const names of [['../outside'], ['report', 'report/child'], ['report', 'report']]) {
    await assert.rejects(buildBenchmarkEvidenceArchive(names.map(name => ({ name, sizeBytes: 0 })), () => {
      assert.fail('invalid paths must be rejected before reading any files')
    }), { httpStatus: 422 })
  }
})

test('Harbor archive lists actual collected files separately from execution records and preserves original bytes', () => {
  const patch = 'diff --git a/a.py b/a.py\n+fixed\n'
  const bytes = archive({
    'run.json': '{"runId":"one"}',
    'submission/result.json': '{}',
    'submission/trajectory.json': '{}',
    'submission/artifacts/manifest.json': JSON.stringify([
      { destination: 'artifacts/tmp/model.patch', type: 'file' },
      { destination: 'artifacts/tmp/base', type: 'file' },
      { destination: 'artifacts/logs', type: 'directory' },
    ]),
    'submission/artifacts/tmp/model.patch': patch,
    'submission/artifacts/tmp/base': '0123456789',
    'submission/artifacts/logs/测试.txt': '中文',
    'submission/artifacts/orphan.txt': 'retained',
  })
  const before = Buffer.from(bytes)
  const listing = listArtifactArchive(bytes)
  assert.equal(listing.expanded, true)
  if (!listing.expanded) throw new Error('Expected expanded archive')
  assert.deepEqual(listing.files.filter(item => item.group === 'submission').map(item => item.name).sort(), [
    'logs/测试.txt', 'tmp/base', 'tmp/model.patch',
  ])
  assert.equal(listing.files.filter(item => item.group === 'record').length, 5)
  const entry = readArtifactArchiveEntry(bytes, 'submission/artifacts/tmp/model.patch', true)
  assert.equal(entry.bytes.toString(), patch)
  assert.equal(entry.mediaType, 'text/x-diff')
  assert.equal(readArtifactArchiveEntry(bytes, 'submission/artifacts/logs/测试.txt').bytes.toString(), '中文')
  assert.deepEqual(bytes, before)
  assert.throws(() => readArtifactArchiveEntry(bytes, '../outside'), /不存在/)
})

test('archive limits use expanded size and file count and cannot be bypassed by member reads', () => {
  const tooLarge = archive({ 'large.txt': Buffer.alloc(ARTIFACT_ARCHIVE_LIMITS.expandedBytes + 1) })
  assert.ok(tooLarge.byteLength < 100_000)
  assert.match(JSON.stringify(listArtifactArchive(tooLarge)), /10 MiB/)
  assert.throws(() => readArtifactArchiveEntry(tooLarge, 'large.txt'), /10 MiB/)
  const files = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`${index}.txt`, '']))
  assert.match(JSON.stringify(listArtifactArchive(archive(files))), /200/)
  const preview = archive({ 'large.txt': Buffer.alloc(ARTIFACT_ARCHIVE_LIMITS.previewBytes + 1) })
  assert.equal(listArtifactArchive(preview).expanded, true)
  assert.throws(() => readArtifactArchiveEntry(preview, 'large.txt', true), /1 MiB/)
  assert.equal(readArtifactArchiveEntry(preview, 'large.txt').bytes.byteLength, ARTIFACT_ARCHIVE_LIMITS.previewBytes + 1)
})

test('generic archives preserve files and nested archives are not recursively expanded', () => {
  const inner = archive({ 'inner.txt': 'hello' })
  const bytes = archive({ '嵌套/answer.zip': inner, '说明.md': '# answer' })
  const listing = listArtifactArchive(bytes)
  assert.equal(listing.expanded, true)
  if (!listing.expanded) throw new Error('Expected expanded archive')
  assert.equal(listing.files.length, 2)
  assert.ok(listing.files.every(file => file.group === 'submission'))
  assert.deepEqual(readArtifactArchiveEntry(bytes, '嵌套/answer.zip').bytes, inner)
})

test('unsafe paths, corrupt compressed data and false expanded sizes are rejected', () => {
  for (const name of ['/absolute.txt', '../escape.txt', 'C:/escape.txt', 'a\\b.txt']) {
    const safeName = 'a'.repeat(name.length)
    const bytes = archive({ [safeName]: 'unsafe' })
    let offset = bytes.indexOf(Buffer.from(safeName))
    while (offset !== -1) {
      bytes.write(name, offset, 'utf8')
      offset = bytes.indexOf(Buffer.from(safeName), offset + name.length)
    }
    assert.equal(listArtifactArchive(bytes).expanded, false, name)
  }
  assert.equal(listArtifactArchive(Buffer.from('not a zip')).expanded, false)
  const bytes = archive({ 'a.txt': Buffer.alloc(4096, 97) })
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  bytes.writeUInt32LE(1, central + 24)
  assert.throws(() => readArtifactArchiveEntry(bytes, 'a.txt'), /校验失败/)
  const crcBytes = archive({ 'a.txt': 'abc' })
  crcBytes.writeUInt32LE(0, crcBytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 16)
  assert.throws(() => readArtifactArchiveEntry(crcBytes, 'a.txt'), /校验失败/)
})
