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

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-insight-benchmark-admin-'))
const databasePath = path.join(testDir, 'benchmark.db')
process.env.AGENT_INSIGHT_HOME = testDir
process.env.DATABASE_URL = `file:${databasePath}`

test('admin imports one Harbor package, reuses the same content, and archives datasets used in experiments', async t => {
  const sqliteModule = 'node:sqlite'
  const { DatabaseSync } = await import(sqliteModule) as {
    DatabaseSync: new (filename: string) => { exec(sql: string): void; close(): void }
  }
  const database = new DatabaseSync(databasePath)
  database.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE AgentEvalDataset (
      id TEXT PRIMARY KEY, user TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      targetAgent TEXT NOT NULL DEFAULT '', targetSkill TEXT NOT NULL DEFAULT '', tagsJson TEXT NOT NULL DEFAULT '[]',
      fieldsJson TEXT NOT NULL DEFAULT '[]', casesJson TEXT NOT NULL DEFAULT '[]', caseCount INTEGER NOT NULL DEFAULT 0,
      generationSource TEXT, generationStatus TEXT,
      referenceCasesJson TEXT NOT NULL DEFAULT '[]', projectionReady INTEGER NOT NULL DEFAULT 0,
      datasetKind TEXT NOT NULL DEFAULT 'ideal_output', createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE BenchmarkDataset (
      id TEXT PRIMARY KEY, agentEvalDatasetId TEXT NOT NULL UNIQUE, user TEXT NOT NULL, name TEXT NOT NULL,
      adapterKey TEXT NOT NULL, contentHash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready',
      caseCount INTEGER NOT NULL DEFAULT 0, sourceJson TEXT NOT NULL DEFAULT '{}',
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (agentEvalDatasetId) REFERENCES AgentEvalDataset(id) ON DELETE CASCADE,
      UNIQUE (user, name)
    );
    CREATE TABLE BenchmarkDatasetCase (
      id TEXT PRIMARY KEY, datasetId TEXT NOT NULL, externalCaseId TEXT NOT NULL, rawCaseJson TEXT NOT NULL,
      publicPayloadJson TEXT NOT NULL, privatePayloadJson TEXT NOT NULL, sourceFingerprint TEXT NOT NULL,
      publicFingerprint TEXT NOT NULL, privateFingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (datasetId) REFERENCES BenchmarkDataset(id) ON DELETE CASCADE,
      UNIQUE (datasetId, externalCaseId), UNIQUE (datasetId, ordinal)
    );
    CREATE TABLE BenchmarkExperimentBinding (
      experimentId TEXT PRIMARY KEY, datasetId TEXT NOT NULL, datasetContentHash TEXT NOT NULL,
      adapterKey TEXT NOT NULL, selectionJson TEXT NOT NULL, runConfigJson TEXT NOT NULL,
      schedulerStatus TEXT NOT NULL DEFAULT 'idle', expectedCaseCount INTEGER NOT NULL,
      callbackOrigin TEXT, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (datasetId) REFERENCES BenchmarkDataset(id)
    );
  `)
  database.close()
  const currentSchema = spawnSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], { env: process.env, encoding: 'utf8' })
  assert.equal(currentSchema.status, 0, currentSchema.stderr)

  const [admin, storage, ownership, prismaModule] = await Promise.all([
    import('@/lib/benchmark/dataset-admin-service'), import('@/server/agent_datasets_storage'),
    import('@/lib/benchmark/dataset-ownership'), import('@/lib/storage/prisma'),
  ])
  t.after(async () => { await prismaModule.prisma.$disconnect(); fs.rmSync(testDir, { recursive: true, force: true }) })
  const sourcePath = path.join(testDir, 'fixture', 'case-1')
  fs.mkdirSync(path.join(sourcePath, 'tests'), { recursive: true })
  fs.writeFileSync(path.join(sourcePath, 'task.toml'), '[task]\nname="org/case-1"\n[metadata.insight.metrics.reward]\nlabel="判定"\nformat="boolean"\ntrueValue=1\nfalseValue=0\n[verifier]\nenvironment_mode = "separate"\n')
  fs.writeFileSync(path.join(sourcePath, 'tests/test.sh'), 'private verifier')
  fs.writeFileSync(path.join(sourcePath, 'instruction.md'), 'do work')
  const imported = await admin.installBenchmarkDataset({ sourcePath })
  assert.equal(imported.caseCount, 1)
  const metricCase = await prismaModule.prisma.benchmarkDatasetCase.findFirstOrThrow({ where: { datasetId: imported.id } })
  assert.equal(JSON.parse(metricCase.publicPayloadJson).metricDefinitions.reward.label, '判定')
  assert.equal((await prismaModule.prisma.benchmarkDatasetCase.findFirstOrThrow({ where: { datasetId: imported.id } })).externalCaseId, 'org/case-1')
  assert.equal(fs.existsSync(sourcePath), true)
  const dataset = await prismaModule.prisma.benchmarkDataset.findUnique({ where: { id: imported.id } })
  assert.equal(dataset?.user, ownership.SYSTEM_BENCHMARK_DATASET_OWNER)
  assert.equal(dataset?.sourceJson.includes(testDir), false)
  const publicDataset = await prismaModule.prisma.agentEvalDataset.findUnique({
    where: { id: dataset?.agentEvalDatasetId },
  })
  const versionHead = await prismaModule.prisma.evaluationAssetHead.findUnique({ where: { user_kind_businessId: { user: ownership.SYSTEM_BENCHMARK_DATASET_OWNER, kind: 'dataset', businessId: dataset!.agentEvalDatasetId } } })
  assert.equal(versionHead?.publishedVersion, 1)
  assert.equal(publicDataset.casesJson.includes('private verifier'), false)
  assert.equal(JSON.parse(publicDataset.casesJson)[0].input, 'do work')
  assert.deepEqual(JSON.parse(publicDataset.tagsJson), [])
  const publicFields = JSON.parse(publicDataset.fieldsJson) as Array<{ key: string; label: string }>
  assert.equal(publicFields.find(field => field.key === 'externalCaseId')?.label, '任务标识')
  await prismaModule.prisma.agentEvalDataset.update({
    where: { id: publicDataset.id },
    data: {
      tagsJson: JSON.stringify(['Harbor', 'fixture-tag']),
      fieldsJson: JSON.stringify(publicFields.map(field => field.key === 'externalCaseId'
        ? { ...field, label: 'Harbor Task' } : field)),
    },
  })

  await prismaModule.prisma.agentEvalDataset.create({
    data: {
      id: 'system-private-fixture',
      user: ownership.SYSTEM_BENCHMARK_DATASET_OWNER,
      name: 'Not shared',
      datasetKind: 'ideal_output',
    },
  })

  const visible = await storage.readAgentDatasetSummaries('user-a')
  const visibleDataset = visible.find((item) => item.id === publicDataset.id)
  assert.deepEqual(visibleDataset?.tags, ['fixture-tag'])
  assert.equal(visibleDataset?.fields.find(field => field.key === 'externalCaseId')?.label, '任务标识')
  assert.equal(visible.some((item) => item.id === 'system-private-fixture'), false)
  const visibleToSecondUser = await storage.readAgentDatasetSummaries('user-b')
  assert.equal(visibleToSecondUser.some((item) => item.id === dataset?.agentEvalDatasetId), true)
  const decorated = await import('@/lib/benchmark/public-dataset')
  const publicRows = await decorated.decoratePublicBenchmarkDatasets('user-b', visibleToSecondUser)
  assert.equal(publicRows[0]?.shared, true)
  assert.equal(publicRows[0]?.benchmark?.adapterKey, 'harbor')
  const duplicate = await admin.installBenchmarkDataset({ sourcePath })
  assert.equal(duplicate.reused, true)
  assert.equal(duplicate.id, imported.id)
  fs.writeFileSync(path.join(sourcePath, 'instruction.md'), 'revised work')
  const overwritten = await admin.installBenchmarkDataset({ sourcePath })
  assert.equal(overwritten.id, imported.id)
  assert.equal(overwritten.reused, false)
  const overwrittenDataset = await prismaModule.prisma.agentEvalDataset.findUniqueOrThrow({ where: { id: publicDataset.id } })
  assert.deepEqual(JSON.parse(overwrittenDataset.tagsJson), ['fixture-tag'])
  fs.writeFileSync(path.join(sourcePath, 'instruction.md'), 'do work')
  assert.equal((await admin.removeSystemBenchmarkDataset(imported.id)).action, 'deleted')
  const referenced = await admin.installBenchmarkDataset({ sourcePath })
  await prismaModule.prisma.experiment.create({ data: { id: 'experiment-1', user: 'fixture-binding', name: 'Referenced Benchmark' } })
  await prismaModule.prisma.benchmarkExperimentBinding.create({ data: {
    experimentId: 'experiment-1', datasetId: referenced.id, datasetContentHash: referenced.contentHash,
    adapterKey: 'harbor', selectionJson: '{}', runConfigJson: '{}', expectedCaseCount: 1,
  } })
  const archived = await admin.removeSystemBenchmarkDataset(referenced.id)
  assert.equal(archived.action, 'archived')
  const archivedDataset = await prismaModule.prisma.benchmarkDataset.findUnique({ where: { id: referenced.id } })
  assert.equal(archivedDataset?.status, 'archived')
  const invalidPath = path.join(testDir, 'invalid.json')
  fs.writeFileSync(invalidPath, '[]')
  await assert.rejects(() => admin.installBenchmarkDataset({ sourcePath: invalidPath }), /Harbor/)
  assert.equal(fs.existsSync(invalidPath), true)

  const startupConfigDir = path.join(testDir, 'startup-config')
  const startupTask = path.join(startupConfigDir, 'startup-task')
  fs.mkdirSync(startupConfigDir)
  fs.cpSync(sourcePath, startupTask, { recursive: true })
  fs.writeFileSync(path.join(startupTask, 'task.toml'), '[verifier]\nenvironment_mode="separate"\n')
  const writeStartupConfig = (datasets: unknown[]) => {
    fs.writeFileSync(path.join(startupConfigDir, 'platform.local.yaml'), JSON.stringify({ benchmarks: { datasets } }))
  }
  const autoImport = () => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/benchmark/auto-import-datasets.ts'], {
    env: { ...process.env, AGENT_INSIGHT_CONFIG_DIR: startupConfigDir, PATH: startupConfigDir + path.delimiter + process.env.PATH },
    encoding: 'utf8',
  })
  const enabled = { source: 'startup-task', autoImport: true }
  writeStartupConfig([
    { source: 'missing-disabled', autoImport: false },
    { source: 'missing-without-opt-in' },
    { source: 'missing-enabled', autoImport: true },
    enabled,
  ])
  const firstStartup = autoImport()
  assert.equal(firstStartup.status, 1, firstStartup.stderr)
  assert.match(firstStartup.stderr, /missing-enabled.*数据集来源不存在/)
  assert.doesNotMatch(firstStartup.stderr, /missing-disabled|missing-without-opt-in/)
  assert.match(firstStartup.stdout, /startup-task 已导入 1 道题/)
  const bootstrapped = await prismaModule.prisma.benchmarkDataset.findFirstOrThrow({
    where: { name: 'startup-task', user: ownership.SYSTEM_BENCHMARK_DATASET_OWNER },
  })
  const { datasetVersion: startupVersion } = JSON.parse(bootstrapped.sourceJson)
  const effectiveConfig = path.join(testDir, 'data/harbor/datasets', startupVersion, 'startup-task/task.toml')
  assert.equal(fs.readFileSync(effectiveConfig, 'utf8'), fs.readFileSync(path.join(startupTask, 'task.toml'), 'utf8'))

  fs.renameSync(startupTask, path.join(startupConfigDir, 'source-moved'))
  writeStartupConfig([enabled])
  const secondStartup = autoImport()
  assert.equal(secondStartup.status, 0, secondStartup.stderr)
  assert.match(secondStartup.stdout, /startup-task 已就绪.*跳过/)
  assert.equal(await prismaModule.prisma.benchmarkDataset.count({ where: { name: 'startup-task' } }), 1)

  const verified = 'swe-bench/swe-bench-verified'
  const subset = path.join(testDir, 'verified-subset')
  fs.cpSync(sourcePath, subset, { recursive: true })
  fs.writeFileSync(path.join(subset, 'task.toml'),
    `[task]\nname="swe-bench/pallets__flask-5014"\n[metadata.insight]\nbenchmarkKey="${verified}"\n`)
  const installed = await admin.installBenchmarkDataset({ sourcePath: subset })
  const subsetRecord = await prismaModule.prisma.benchmarkDataset.findUniqueOrThrow({ where: { id: installed.id } })
  assert.equal(JSON.parse(subsetRecord.sourceJson).benchmarkKey, verified)
  assert.equal(JSON.parse(subsetRecord.sourceJson).kind, 'harbor-directory')

  const { datasetMirrorArgs } = await import('@/lib/benchmark/verified-dataset')
  const { importBenchmarkDataset } = await import('@/lib/benchmark/dataset-service')
  const { default: ids } = await import('@/lib/benchmark/swe-bench-verified-ids.json')
  const legacySource = { kind: 'harbor-directory', datasetVersion: startupVersion }
  const legacy = await importBenchmarkDataset({
    user: ownership.SYSTEM_BENCHMARK_DATASET_OWNER, name: 'local snapshot', source: legacySource,
    cases: ids.map(taskId => ({ taskId: 'swe-bench/' + taskId, datasetVersion: startupVersion, input: taskId })),
  })
  const legacyRecord = () => prismaModule.prisma.benchmarkDataset.findUniqueOrThrow({ where: { id: legacy.id } })
  assert.deepEqual(await datasetMirrorArgs(await legacyRecord()), ['--benchmark-key', verified])
  const updated = await legacyRecord()
  assert.deepEqual(JSON.parse(updated.sourceJson), { ...legacySource, benchmarkKey: verified })
  assert.equal(updated.contentHash, legacy.contentHash)
  assert.deepEqual(await datasetMirrorArgs(updated), ['--benchmark-key', verified])

  const cli = path.join(startupConfigDir, 'harbor')
  fs.writeFileSync(cli, `#!/bin/sh
set -eu
test "$1 $2 $3 $4 $5" = "datasets download org/issues@v1 --export --output-dir"
mkdir -p "$6/issues"
cp -R "$AGENT_INSIGHT_CONFIG_DIR/source-moved" "$6/issues/issue-1"
cp -R "$AGENT_INSIGHT_CONFIG_DIR/source-moved" "$6/issues/issue-2"
`, { mode: 0o755 })
  writeStartupConfig([{ hub: 'org/issues@v1', autoImport: true }])
  const fromHub = autoImport()
  assert.equal(fromHub.status, 0, fromHub.stderr)
  assert.match(fromHub.stdout, /issues 已导入 2 道题/)
  const hubDataset = await prismaModule.prisma.benchmarkDataset.findFirstOrThrow({ where: { name: 'issues' } })
  assert.equal(JSON.parse(hubDataset.sourceJson).hub, 'org/issues@v1')
  fs.writeFileSync(cli, '#!/bin/sh\nexit 1\n')
  const restart = autoImport()
  assert.equal(restart.status, 0, restart.stderr)
  assert.match(restart.stdout, /issues 已就绪.*跳过/)
  assert.equal(await prismaModule.prisma.benchmarkDatasetCase.count({ where: { datasetId: hubDataset.id } }), 2)
})

test('Verified identity requires the full official list or a validated subset declaration', async () => {
  const { verifiedDatasetKey } = await import('@/lib/benchmark/verified-dataset')
  const { default: ids } = await import('@/lib/benchmark/swe-bench-verified-ids.json')
  const key = 'swe-bench/swe-bench-verified'
  const cases = ids.map(id => ({ taskId: 'swe-bench/' + id }))
  const flask = { taskId: 'swe-bench/pallets__flask-5014' }
  assert.equal(verifiedDatasetKey(cases), key)
  assert.equal(verifiedDatasetKey([flask]), undefined)
  assert.equal(verifiedDatasetKey([{ ...flask, benchmarkKey: key }]), key)
  assert.equal(verifiedDatasetKey([flask], key + '@v1'), key)
  const shared = { taskId: 'swe-bench/astropy__astropy-12907' }
  assert.equal(verifiedDatasetKey([{ ...shared, benchmarkKey: key }]), key)
  assert.equal(verifiedDatasetKey([shared], 'swe-bench/swe-bench-lite'), undefined)
  assert.equal(verifiedDatasetKey([...cases.slice(1), cases[1]]), undefined)
  assert.throws(() => verifiedDatasetKey([{ taskId: 'other', benchmarkKey: key }]), /官方 Verified 题号/)
})
