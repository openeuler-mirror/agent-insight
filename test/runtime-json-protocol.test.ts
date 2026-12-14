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
import test from 'node:test'
import { validateDefinition, type AgentOptions, normalizeAgentOptions, resolveAgentOptions } from '../packages/agent-runtime/index.cjs'
import { loadRuntimeDefinitions } from '../packages/agent-runtime/loader.cjs'

function runtimeFixture(settings?: { root: string; env: Record<string, string> }) {
  const definition = settings
    ? loadRuntimeDefinitions(settings).find(item => item.descriptor.runtimeKey === 'native-config-fixture')!.descriptor
    : validateDefinition({ runtimeKey: 'native-config-fixture', displayName: '原生配置测试 Runtime',
      definitionDigest: `sha256:${'a'.repeat(64)}`, targets: [{ platform: 'opencode', agent: 'build' }],
      parameterGroups: [], parameters: [], presets: [],
      configuration: { version: 2, structure: 'nested', defaults: {}, delivery: 'json-file' } })
  const options: AgentOptions = {
    version: 2, runtimeKey: definition.runtimeKey, definitionDigest: definition.definitionDigest,
    values: {
      ...definition.configuration!.defaults,
      search: { retry: { enabled: false, delays: [0, 100, null, { mode: 'adaptive' }] } },
      extension: { args: ['--business-value'], token: 'logical-token', command: 'data', shell: 'data' },
      'custom.key': { nested: [{ enabled: true }, '5', 5] },
    },
  }
  return { definition, options }
}

test('v2 business fields are accepted only in the validated JSON namespace and by v2 definitions', () => {
  const { definition, options } = runtimeFixture()
  assert.deepEqual(normalizeAgentOptions(options, definition), options)
  const legacyDefinition = validateDefinition({ runtimeKey: 'legacy', displayName: 'Legacy',
    definitionDigest: `sha256:${'b'.repeat(64)}`, targets: [{ platform: 'legacy', agent: '*' }],
    parameterGroups: [], parameters: [], presets: [] })
  assert.throws(() => resolveAgentOptions([legacyDefinition], 'legacy', 'build', {
    ...options, runtimeKey: legacyDefinition.runtimeKey, definitionDigest: legacyDefinition.definitionDigest,
  }), { code: 'CLIENT_UPGRADE_REQUIRED' })
  assert.throws(() => normalizeAgentOptions({ ...options, version: undefined, values: { args: 'unexpected' } }),
    { code: 'AGENT_OPTIONS_INVALID' })
  assert.throws(() => normalizeAgentOptions({ ...options, version: 3 }), { code: 'CLIENT_UPGRADE_REQUIRED' })
  assert.throws(() => normalizeAgentOptions({ ...options, values: { nested: undefined } }), { code: 'AGENT_OPTIONS_INVALID' })
})
