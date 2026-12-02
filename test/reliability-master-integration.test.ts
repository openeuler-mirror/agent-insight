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
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = path.resolve(__dirname, '..')

function read(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

test('experiment schema keeps comparison groups and generated trace attempts', () => {
  const schema = read('prisma/schema.prisma')

  assert.match(schema, /groups\s+ExperimentGroup\[\]/)
  assert.match(schema, /traceAttempts\s+ExperimentTraceAttempt\[\]/)
  assert.match(schema, /groupId\s+String\?/)
  assert.match(schema, /faultInjectionType\s+String\?/)
  assert.match(schema, /model ExperimentTraceAttempt/)
})

test('experiment UI and run route keep comparison and generated trace flows separate', () => {
  const page = read('src/components/eval/ExperimentWizard.tsx')
  const runRoute = read('src/app/api/experiments/[id]/run/route.ts')
  const coreDispatch = read('src/lib/storage-core/experiment-routes.ts')

  assert.match(page, /useState<'single' \| 'llm'>\('single'\)/)
  assert.match(page, /useState<'existing' \| 'generate'>/)
  assert.match(page, /skillPreset === 'trigger' \|\| skillPreset === 'skill-ab' \? 'generate' : 'existing'/)
  assert.match(page, /expType === 'single' && traceMode === 'generate'/)
  assert.match(runRoute, /coreExperimentWriteRoute\(req,\(\)=>runCoreExperimentRoute\(id\)\)/)
  const comparisonDispatch = coreDispatch.indexOf("if (experiment.type === 'llm')")
  const generatedTraceDispatch = coreDispatch.indexOf('if (wantGenerate && !wantFi)')
  assert.notEqual(comparisonDispatch, -1, 'comparison dispatch guard must exist')
  assert.notEqual(generatedTraceDispatch, -1, 'generated-trace dispatch must exist')
  assert.ok(
    comparisonDispatch < generatedTraceDispatch,
    'comparison dispatch must happen before generated-trace orchestration',
  )
  assert.match(coreDispatch.slice(comparisonDispatch, generatedTraceDispatch), /await startComparisonRun\(/)
  assert.match(coreDispatch.slice(generatedTraceDispatch), /await prepareCoreTraceRun\(/)
})

test('setup and CLI retain upstream collectors and reliability installers', () => {
  const autoSetup = read('src/app/api/ingest/setup/auto/route.ts')
  const setup = read('src/app/api/ingest/setup/route.ts')
  const cli = read('bin/cli.js')

  for (const framework of ['llamaindex', 'pi-agent', 'qwencode', 'xiaoo', 'codex']) {
    assert.match(autoSetup, new RegExp(`['\"]${framework}['\"]`))
  }
  assert.match(autoSetup, /install_agent_insight_ras/)
  assert.match(setup, /install_agent_insight_client/)
  assert.match(setup, /\$INSTALL_XIAOO" = "false"[\s\S]*\$INSTALL_QWENCODE" = "false"/)
  assert.match(cli, /install \[--frameworks <comma-list>\]/)
  const installableFrameworks = /const INSTALLABLE_FRAMEWORKS = new Set\(\[([\s\S]*?)\]\)/.exec(cli)?.[1] || ''
  for (const framework of ['xiaoo', 'qwencode', 'codex', 'pi-agent']) {
    assert.match(installableFrameworks, new RegExp(`['"]${framework}['"]`))
  }
  assert.match(cli, /install-ras/)
  assert.match(cli, /install-fault-injection/)
})

test('trace detail renders persisted millisecond latency without multiplying it again', () => {
  const tracePage = read('src/app/(main)/trace/page.tsx')

  assert.match(tracePage, /value=\{formatDurationMs\(latency\)\}/)
  assert.doesNotMatch(tracePage, /value=\{formatLatencySeconds\(latency\)\}/)
})
