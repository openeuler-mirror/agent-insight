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

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const yaml = require('./yaml.cjs')

const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0
const nullableString = (value) => value === null || (typeof value === 'string' && value.trim().length > 0 && !/[\r\n]/.test(value))
const leaf = (defaultValue, valid, normalize) => ({ defaultValue, valid, normalize })
const boolean = (defaultValue) => leaf(defaultValue, (value) => typeof value === 'boolean')
const integer = (defaultValue) => leaf(defaultValue, positiveInteger)
const choice = (defaultValue, values) => leaf(defaultValue, (value) => values.includes(value))

function resolvePath(value, filePath) {
  if (value === null) return null
  const expanded = value.trim().replace(/^(?:~|\$HOME|\$\{HOME\})(?=[/\\]|$)/, os.homedir())
  return path.resolve(path.dirname(filePath), expanded)
}

function source(value, filePath) {
  if (value === null) return null
  value = value.trim()
  if (/^https?:\/\//i.test(value)) {
    new URL(value)
    return value.trim()
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) throw new Error('必须是 HTTP(S) 地址或文件路径')
  return resolvePath(value, filePath)
}

function gitSource(value, filePath) {
  if (value === null) return null
  value = value.trim()
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) throw new Error('Git 根地址不能包含凭证、query 或 fragment')
    return value.trim()
  }
  return source(value, filePath)
}

function runtimeOverrides(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([key, runtime]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(key) || !runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return false
    if (Object.keys(runtime).some(key => key !== 'defaults')) return false
    if (runtime.defaults === undefined) return true
    if (!runtime.defaults || typeof runtime.defaults !== 'object' || Array.isArray(runtime.defaults)) return false
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../agent-runtime/parameter-json.cjs').validateParameterObject(runtime.defaults)
      return true
    }
    catch { return false }
  })
}

const { sourceUrl, datasetMirrors, packageEnvironment } = require('./benchmark-mirrors.cjs')

const schemas = {
  platform: {
    benchmarks: {
      datasets: leaf([], Array.isArray),
      'swe-bench': {
        dataset: { autoImport: boolean(true), source: leaf(null, nullableString, source) },
        loader: { sourceArchive: leaf(null, nullableString, source), python: leaf(null, nullableString, resolvePath) },
      },
      'zsoft-l1': {
        dataset: {
          autoImport: boolean(true),
          source: leaf(null, nullableString, source),
          revision: leaf(null, value => value === null || (typeof value === 'string' && /^[a-f0-9]{40}$/.test(value))),
        },
      },
      scheduling: {
        maxPendingEvaluations: integer(256),
        maxPendingEvaluationsPerUser: integer(128),
      },
      reliability: {
        maxSlots: integer(2000),
      },
    },
  },
  executor: {
    mirrors: {
      common: {
        pypiIndexUrl: leaf(null, sourceUrl),
        uvReleaseBaseUrl: leaf('', sourceUrl),
        pythonInstallMirror: leaf('', sourceUrl),
      },
      datasets: leaf({}, datasetMirrors),
    },
    retention: { days: integer(7) },
    benchmarks: {
      'swe-bench': {
        gitSource: leaf(null, nullableString, gitSource),
        images: {
          source: choice('official', ['official', 'epoch']),
          arch: choice('auto', ['auto', 'x86_64', 'arm64']),
          allowNonOfficial: boolean(false),
          proxyPrefix: leaf(null, (value) => value === null || (typeof value === 'string' && /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)*$/i.test(value))),
          verifiedMirrorRepositories: leaf(null, (value) => value === null || (Array.isArray(value) && value.length <= 8 && value.every((item) => typeof item === 'string' && /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+$/.test(item)))),
        },
      },
    },
    runtimes: leaf({}, runtimeOverrides),
    execution: leaf({}, value => value && typeof value === 'object' && !Array.isArray(value)),
  },
}

const legacySettings = {
  platform: {
    AGENT_INSIGHT_BENCHMARK: 'benchmarks.swe-bench.dataset.autoImport',
    SWE_BENCH_DATASET_SOURCE: 'benchmarks.swe-bench.dataset.source',
    SWE_BENCH_DATASET_PATH: 'benchmarks.swe-bench.dataset.source',
    SWE_BENCH_DATASET_URL: 'benchmarks.swe-bench.dataset.source',
    SWE_BENCH_SOURCE_ARCHIVE_SOURCE: 'benchmarks.swe-bench.loader.sourceArchive',
    SWE_BENCH_SOURCE_ARCHIVE_URL: 'benchmarks.swe-bench.loader.sourceArchive',
    SWE_BENCH_PYTHON: 'benchmarks.swe-bench.loader.python',
    ZSOFT_DATASET_SOURCE: 'benchmarks.zsoft-l1.dataset.source',
    ZSOFT_DATASET_REVISION: 'benchmarks.zsoft-l1.dataset.revision',
    AGENT_INSIGHT_BENCHMARK_MAX_PENDING_EVALUATIONS: 'benchmarks.scheduling.maxPendingEvaluations',
    AGENT_INSIGHT_BENCHMARK_MAX_PENDING_EVALUATIONS_PER_USER: 'benchmarks.scheduling.maxPendingEvaluationsPerUser',
  },
  executor: { SWE_BENCH_GIT_SOURCE: 'benchmarks.swe-bench.gitSource' },
}
const warned = new Set()

function warnLegacy(scope, env = process.env, warn = console.warn) {
  for (const [name, field] of Object.entries(legacySettings[scope])) {
    const key = `${scope}:${name}`
    if (env[name] !== undefined && !warned.has(key)) {
      warned.add(key)
      warn(`⚠ ${name} 已迁移至 config/benchmark/${scope}.local.yaml 的 ${field}，不再生效。`)
    }
  }
}

function defaults(schema) {
  if ('defaultValue' in schema) return structuredClone(schema.defaultValue)
  return Object.fromEntries(Object.entries(schema).map(([key, item]) => [key, defaults(item)]))
}

function apply(target, schema, values, filePath, prefix = '') {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`${filePath}: ${prefix || '根节点'} 必须是配置对象`)
  for (const [key, value] of Object.entries(values)) {
    const field = prefix ? `${prefix}.${key}` : key
    if (!Object.hasOwn(schema, key)) throw new Error(`${filePath}: 未知配置字段 ${field}`)
    const rule = schema[key]
    if ('defaultValue' in rule) {
      try {
        if (!rule.valid(value)) throw new Error('类型或取值不合法')
        if (field === 'runtimes') {
          for (const [runtimeKey, runtime] of Object.entries(value)) {
            target[key][runtimeKey] = { defaults: { ...target[key][runtimeKey]?.defaults, ...structuredClone(runtime.defaults || {}) } }
          }
        } else if (field === 'execution') {
          const merge = (base, next) => Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(next)])].map(key => [key,
            next[key] === undefined ? base[key]
              : base[key] && next[key] && typeof base[key] === 'object' && typeof next[key] === 'object' && !Array.isArray(base[key]) && !Array.isArray(next[key])
                ? merge(base[key], next[key]) : structuredClone(next[key]),
          ]))
          target[key] = merge(target[key], value)
        } else target[key] = rule.normalize ? rule.normalize(value, filePath) : structuredClone(value)
      } catch (error) {
        throw new Error(`${filePath}: ${field} ${error.message}`)
      }
    } else apply(target[key], rule, value, filePath, field)
  }
}

function loadProjectConfig(scope, options = {}) {
  if (!Object.hasOwn(schemas, scope)) throw new Error(`未知配置范围：${scope}`)
  const env = options.env || process.env
  warnLegacy(scope, env, options.warn || console.warn)
  const config = defaults(schemas[scope])
  const root = options.root || env.AGENT_INSIGHT_PACKAGE_ROOT || path.resolve(__dirname, '../..')
  const configuredDir = options.configDir || env.AGENT_INSIGHT_CONFIG_DIR
  const directory = configuredDir ? path.resolve(root, configuredDir) : path.join(root, 'config', 'benchmark')
  const installedExecutor = scope === 'executor' && !configuredDir && fs.existsSync(path.join(root, 'reliability-client.cjs'))
  const localDirectory = installedExecutor
    ? path.join(createRequire(path.join(root, 'package.json'))('./agent-insight-home.cjs').getAgentInsightHome(env), 'config')
    : directory
  for (const filePath of [path.join(directory, `${scope}.yaml`), path.join(localDirectory, `${scope}.local.yaml`)]) {
    let text
    try { text = fs.readFileSync(filePath, 'utf8') }
    catch (error) { if (error.code === 'ENOENT') continue; throw error }
    let values
    try { values = yaml.load(text, { schema: yaml.JSON_SCHEMA }) }
    catch (error) { throw new Error(`${filePath}: ${error.message}`) }
    apply(config, schemas[scope], values === undefined ? {} : values, filePath)
  }
  if (scope === 'executor') {
    const images = config.benchmarks['swe-bench'].images
    if (images.source === 'epoch' && (!images.allowNonOfficial || images.arch === 'x86_64')) {
      throw new Error('config/benchmark/executor.yaml: benchmarks.swe-bench.images.source=epoch 需要允许非官方镜像且使用 ARM64')
    }
    config.execution = require('./execution.cjs').normalizeExecutionConfig(config.execution)
  }
  return config
}

module.exports = { loadProjectConfig, warnLegacy, legacySettings, packageEnvironment }
