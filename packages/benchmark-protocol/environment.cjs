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

'use strict'

const { digest } = require('./execution.cjs')
const PROTOCOL = 'execution-environment/v1'
const ACTION = 'PREPARE_EXECUTION_ENVIRONMENT'
const TIMEOUT_MS = 45 * 60 * 1000
const RECEIPT_TIMEOUT_MS = 30_000
const key = /^[a-z][a-z0-9-]{0,63}$/
const text = (value, max = 256) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value)
function invalid() { throw Object.assign(new Error('执行环境请求不合法，请重新选择数据集和执行主机'), { code: 'ENVIRONMENT_CONTEXT_INVALID' }) }
function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) invalid()
}
function validateContext(value) {
  fields(value, ['protocol', 'clientId', 'dataset', 'platform', 'agent', 'model', 'agentOptions', 'experiment'])
  if (value.protocol !== PROTOCOL || !text(value.clientId) || !key.test(value.platform) || !text(value.agent, 128)
    || typeof value.model !== 'string' || value.model.length > 512 || /[\x00-\x1f]/.test(value.model)) invalid()
  fields(value.dataset, ['id', 'adapterKey', 'revision', 'caseIds', 'faultTypes'])
  const ds = value.dataset
  if (!text(ds.id) || !key.test(ds.adapterKey) || !text(ds.revision)
    || !Array.isArray(ds.caseIds) || ds.caseIds.length > 500 || ds.caseIds.some(id => typeof id !== 'string' || !id.length || id.length > 65536 || id.includes('\0'))
    || !Array.isArray(ds.faultTypes) || ds.faultTypes.some(id => !text(id, 128))) invalid()
  fields(value.experiment, ['mode', 'timeoutSeconds', 'concurrency', 'reliability'])
  if (!['generate', 'skill-ab', 'trigger'].includes(value.experiment.mode)
    || !Number.isSafeInteger(value.experiment.timeoutSeconds) || value.experiment.timeoutSeconds < 1
    || !Number.isSafeInteger(value.experiment.concurrency) || value.experiment.concurrency < 1) invalid()
  // Harbor 可靠性评测：客户端的扰动组件必须与平台冻结的目录版本一致。
  if (value.experiment.reliability !== undefined) {
    fields(value.experiment.reliability, ['catalogVersion'])
    if (!text(value.experiment.reliability.catalogVersion, 128)) invalid()
  }
  if (value.agentOptions !== undefined && (!value.agentOptions || typeof value.agentOptions !== 'object' || Array.isArray(value.agentOptions))) invalid()
  if (JSON.stringify(value).length > 256 * 1024) invalid()
  return structuredClone(value)
}
const isHostOpenCodeAgent = agent => /^opencode-host\.[A-Za-z0-9_.-]{1,114}$/.test(agent)

function supportsHarborReliability(agent) {
  return isHostOpenCodeAgent(agent) || agent === 'xiaoo'
}

function harborAgentForTarget(platform, agent) {
  if (platform === 'opencode' && /^[A-Za-z0-9_.-]{1,114}$/.test(agent)) return `opencode-host.${agent}`
  if (platform === 'xiaoo' && agent === 'defaultagent') return 'xiaoo'
  if (platform === 'jiuwenswarm' || platform === 'openjiuwen') {
    if (agent === 'main_agent') return 'jiuwenswarm'
    if (/^jiuwen-ee-[A-Za-z0-9_-]{1,100}$/.test(agent)) return 'jiuwenswarm-enterprise'
  }
  if ((platform === 'claude-code' || platform === 'codex') && agent === platform) return agent
  return null
}
function contextDigest(value) { return digest(validateContext(value)) }
function preparationMessage(state, durationHint) {
  if (state === 'checking') return '正在检查运行环境…'
  if (state === 'preparing') return durationHint === 'first_install_minutes'
    ? '正在准备运行环境，首次可能需要几分钟。完成后将自动进入下一步。'
    : durationHint === 'minutes' ? '正在准备运行环境，可能需要几分钟。完成后将自动进入下一步。' : '正在准备运行环境…'
  return ''
}
module.exports = { PROTOCOL, ACTION, TIMEOUT_MS, RECEIPT_TIMEOUT_MS, validateContext, contextDigest, preparationMessage, harborAgentForTarget, isHostOpenCodeAgent, supportsHarborReliability }
