#!/usr/bin/env node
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

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseConfig(source, file) {
  let at = source.charCodeAt(0) === 0xfeff ? 1 : 0
  const strings = new Map()
  const invalid = () => { throw new Error(`Invalid JSON/JSONC configuration: ${file} at ${at}`) }
  const skip = () => {
    while (at < source.length) {
      if (/\s/.test(source[at])) { at++; continue }
      if (source.slice(at, at + 2) === '//') {
        while (at < source.length && source[at] !== '\n') at++
      } else if (source.slice(at, at + 2) === '/*') {
        const end = source.indexOf('*/', at + 2)
        if (end < 0) invalid()
        at = end + 2
      } else break
    }
  }
  const string = () => {
    const start = at++
    while (at < source.length) {
      const char = source[at++]
      if (char === '\\') { at++; continue }
      if (char === '"') {
        try { return { start, end: at, value: JSON.parse(source.slice(start, at)) } } catch { invalid() }
      }
    }
    invalid()
  }
  const value = (field, depth = 0) => {
    if (depth > 128) invalid()
    skip()
    if (source[at] === '"') {
      const token = string()
      strings.set(JSON.stringify(field), token)
      return token.value
    }
    if (source[at] === '{' || source[at] === '[') {
      const isObject = source[at++] === '{'
      const end = isObject ? '}' : ']'
      const result = isObject ? Object.create(null) : []
      skip()
      if (source[at] === end) { at++; return result }
      while (at < source.length) {
        let key = result.length
        if (isObject) {
          if (source[at] !== '"') invalid()
          key = string().value
          if (Object.hasOwn(result, key)) throw new Error(`Duplicate JSON key in configuration: ${file}`)
          skip()
          if (source[at++] !== ':') invalid()
        }
        result[key] = value([...field, key], depth + 1)
        skip()
        if (source[at] === end) { at++; return result }
        if (source[at++] !== ',') invalid()
        skip()
        if (source[at] === end) { at++; return result }
      }
      invalid()
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(at))
    if (!literal) invalid()
    at += literal[0].length
    return JSON.parse(literal[0])
  }
  const data = value([])
  skip()
  if (at !== source.length || !object(data)) invalid()
  return { data, strings }
}

function stateLocation(insightDir) {
  return path.join(path.resolve(insightDir), 'inference-proxy', 'config-state.json')
}

function loadState(file) {
  if (!fs.existsSync(file)) return { version: 1, files: {}, routes: [] }
  let state
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { throw new Error('Invalid inference configuration state') }
  if (state?.version !== 1 || !object(state.files) || !Array.isArray(state.routes)) throw new Error('Invalid inference configuration state')
  return state
}

function atomicWrite(file, bytes, mode, expected) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', mode)
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    if (expected && !fs.readFileSync(file).equals(expected)) throw new Error(`Configuration changed concurrently: ${file}`)
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) } catch {}
  }
}

function readConfig(file) {
  const resolved = fs.realpathSync(path.resolve(file))
  const stat = fs.statSync(resolved)
  if (!stat.isFile()) throw new Error(`Configuration is not a regular file: ${file}`)
  const bytes = fs.readFileSync(resolved)
  const source = bytes.toString('utf8')
  if (!Buffer.from(source).equals(bytes)) throw new Error(`Invalid UTF-8 configuration: ${file}`)
  return { file: resolved, bytes, source, mode: stat.mode & 0o777, ...parseConfig(source, resolved) }
}

function replaceTokens(document, replacements) {
  let source = document.source
  for (const { token, replacement } of replacements.sort((a, b) => b.token.start - a.token.start)) {
    source = source.slice(0, token.start) + replacement + source.slice(token.end)
  }
  return Buffer.from(source)
}

function commit(stateFile, state, changes, backups, onBackup) {
  for (const item of [...changes, ...backups]) {
    if (!fs.readFileSync(item.file).equals(item.bytes)) throw new Error(`Configuration changed concurrently: ${item.file}`)
  }
  const root = path.dirname(stateFile)
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const item of backups) {
    fs.mkdirSync(path.dirname(item.original), { recursive: true, mode: 0o700 })
    if (!fs.existsSync(item.original)) atomicWrite(item.original, item.bytes, 0o600)
    if (!fs.existsSync(item.latest) || !fs.readFileSync(item.latest).equals(item.restored)) atomicWrite(item.latest, item.restored, 0o600)
    onBackup?.({ file: item.file, original: item.original, latest: item.latest })
  }
  // Publish routes first so any successfully rewritten file already has a live upstream mapping.
  atomicWrite(stateFile, Buffer.from(JSON.stringify(state, null, 2) + '\n'), 0o600)
  for (const item of changes) {
    atomicWrite(item.file, item.next, item.mode, item.bytes)
  }
}

const openAiDialectPackages = new Set([
  '@ai-sdk/openai-compatible', '@ai-sdk/openai', '@ai-sdk/deepseek', '@ai-sdk/xai', '@ai-sdk/groq',
  '@openrouter/ai-sdk-provider', '@opencode/ai/providers/openai-compatible', '@opencode/ai/providers/openai',
]);
const anthropicDialectPackages = new Set([
  '@ai-sdk/anthropic', '@opencode/ai/providers/anthropic',
]);

function candidates(document, agent) {
  const groups = agent === 'qoder' ? ['providers'] : ['provider', 'providers']
  return groups.flatMap(group => {
    const providers = document.data[group]
    if (providers === undefined) return []
    if (!object(providers)) throw new Error(`Invalid provider object in configuration: ${document.file}`)
    return Object.entries(providers).map(([id, provider]) => {
      const native = agent === 'opencode' && group === 'providers'
      const field = agent === 'qoder' ? [group, id, 'baseUrl'] : [group, id, native ? 'settings' : 'options', 'baseURL']
      let protocol
      if (agent === 'qoder') {
        if (provider?.type === 'openai-compatible' && (!provider.protocol || provider.protocol === 'openai')) protocol = 'openai'
        if (provider?.type === 'anthropic-compatible' && (!provider.protocol || provider.protocol === 'anthropic')) protocol = 'anthropic'
      } else {
        const pkg = native ? provider?.package?.replace(/^aisdk:/, '') : provider?.npm
        if (openAiDialectPackages.has(pkg) || (native && !pkg && id === 'openai')) protocol = 'openai'
        if (anthropicDialectPackages.has(pkg) || (native && !pkg && id === 'anthropic')) protocol = 'anthropic'
      }
      if (native && provider?.settings?.transport && provider.settings.transport !== 'http') protocol = undefined
      return { field, protocol, token: document.strings.get(JSON.stringify(field)) }
    })
  })
}

// 全局配置按加载顺序覆盖。协议和地址可能分别来自不同文件。
function globalCandidates(documents, env) {
  const byDocument = new Map(documents.map(document => [document, []]))
  const effective = new Map()
  for (const document of documents) {
    for (const group of ['provider', 'providers']) {
      const providers = document.data[group]
      if (providers === undefined) continue
      if (!object(providers)) throw new Error(`Invalid provider object in configuration: ${document.file}`)
      const options = group === 'providers' ? 'settings' : 'options'
      for (const [id, provider] of Object.entries(providers)) {
        const key = JSON.stringify([group, id])
        const previous = effective.get(key)
        const settings = provider?.[options]
        if (!object(provider) || (settings !== undefined && !object(settings))) {
          throw new Error(`Cannot determine effective OpenCode endpoint: ${document.file}`)
        }
        const merged = { ...previous?.provider, ...provider, [options]: { ...previous?.provider[options], ...settings } }
        const source = Object.hasOwn(settings || {}, 'baseURL') ? document : previous?.source
        effective.set(key, { group, id, provider: merged, source, document })
      }
    }
  }
  for (const { group, id, provider, source, document } of effective.values()) {
    const owner = source || document
    const [candidate] = candidates({ ...owner, data: { [group]: { [id]: provider } } }, 'opencode')
    if (env.OPENCODE_CONFIG_CONTENT?.trim() || (source && !candidate.token)) candidate.reason = 'unknown_endpoint_source'
    byDocument.get(owner).push(candidate)
  }
  return byDocument
}

function upstreamAddress(raw, env) {
  const variable = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw)
  const address = variable ? env[variable[1]] : raw
  if (typeof address !== 'string' || !address.trim()) return { reason: 'missing_environment_variable' }
  let url
  try { url = new URL(address) } catch { return { reason: 'invalid_upstream' } }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return { reason: 'invalid_upstream' }
  if (/^\/managed\/(?:opencode|qoder)(?:\/|$)/.test(url.pathname)) return { reason: 'unknown_managed_endpoint' }
  return { resolved: url.href.replace(/\/$/, '') }
}

export function syncConfigFiles({ insightDir, origin, files, env = process.env, onBackup, globalOnly = false }) {
  const gateway = new URL(origin)
  if (!['http:', 'https:'].includes(gateway.protocol) || gateway.username || gateway.password || gateway.search || gateway.hash || gateway.pathname !== '/') throw new Error('Invalid inference gateway origin')
  const stateFile = stateLocation(insightDir)
  const state = loadState(stateFile)
  const changes = [], unsupported = [], managedEndpoints = [], backups = []
  const documents = new Map(), loadOrder = []
  for (const item of files) {
    if (!['qoder', 'opencode'].includes(item.agent)) throw new Error('Unsupported Agent configuration type')
    if (!fs.existsSync(item.file)) { unsupported.push({ ...item, reason: 'missing_file' }); continue }
    // 重复引用参与每一次覆盖，但同一真实文件只备份、写回一次。
    const file = fs.realpathSync(path.resolve(item.file))
    const previous = documents.get(file)
    if (previous && (!globalOnly || previous.agent !== item.agent)) throw new Error(`Duplicate configuration file: ${file}`)
    const document = previous || { ...readConfig(file), agent: item.agent }
    documents.set(file, document)
    loadOrder.push(document)
  }
  const global = globalOnly ? globalCandidates(loadOrder, env) : null
  for (const document of documents.values()) {
    const existing = state.files[document.file]
    if (existing && existing.agent !== document.agent) throw new Error('Configuration Agent ownership mismatch')
    const entry = { agent: document.agent, fields: existing?.fields || {} }
    const replacements = []
    const restoredTokens = []
    for (const [key, prior] of Object.entries(entry.fields)) {
      const token = document.strings.get(key)
      const owned = token && [prior, ...(prior.aliases || [])].find(record => record.managed === token.value)
      if (!owned) continue
      const restore = { token, replacement: owned.originalToken || JSON.stringify(owned.original) }
      restoredTokens.push(restore)
      // 即使无法确定当前生效来源，也要解除旧版本对动态地址的固定转发。
      if (globalOnly && owned.original.includes('{env:')) replacements.push(restore)
    }
    for (const candidate of global?.get(document) ?? candidates(document, document.agent)) {
      const { field, protocol, token } = candidate
      const reject = reason => unsupported.push({ agent: document.agent, file: document.file, field, reason })
      if (candidate.reason) { reject(candidate.reason); continue }
      if (!token) { reject(protocol ? 'missing_explicit_endpoint' : 'unsupported_provider'); continue }
      const key = JSON.stringify(field)
      const prior = entry.fields[key]
      const owned = prior && [prior, ...(prior.aliases || [])].find(record => record.managed === token.value)
      const original = owned ? owned.original : token.value
      if (globalOnly && original.includes('{env:')) {
        reject('dynamic_environment_endpoint')
        continue
      }
      if (!protocol) { reject('unsupported_provider'); continue }
      const upstream = upstreamAddress(original, env)
      if (upstream.reason) { reject(upstream.reason); continue }
      const basePath = `/managed/${document.agent}/${digest(JSON.stringify([document.file, field, upstream.resolved, protocol])).slice(0, 24)}`
      const route = { basePath, agent: document.agent, protocol, upstreamBaseUrl: upstream.resolved }
      const known = state.routes.find(route => route.basePath === basePath)
      if (known && JSON.stringify(known) !== JSON.stringify(route)) throw new Error('Conflicting managed inference route')
      if (!known) state.routes.push(route)
      const managed = gateway.origin + basePath
      const aliases = [...(prior?.aliases || [])]
      if (prior && prior.managed !== managed && !aliases.some(alias => alias.managed === prior.managed)) {
        aliases.push({ original: prior.original, originalToken: prior.originalToken, managed: prior.managed })
      }
      entry.fields[key] = { field, original, originalToken: owned ? (owned.originalToken || JSON.stringify(original)) : document.source.slice(token.start, token.end), managed, aliases }
      managedEndpoints.push({ agent: document.agent, file: document.file, field })
      if (token.value !== managed) replacements.push({ token, replacement: JSON.stringify(managed) })
    }
    if (Object.keys(entry.fields).length) {
      const dir = path.join(path.dirname(stateFile), 'backups', digest(document.file))
      entry.backups = { original: path.join(dir, 'original.jsonc'), latest: path.join(dir, 'latest.jsonc') }
      backups.push({ ...document, ...entry.backups, restored: replaceTokens(document, restoredTokens) })
      state.files[document.file] = entry
    }
    if (replacements.length) changes.push({ ...document, next: replaceTokens(document, replacements) })
  }
  if (Object.keys(state.files).length || state.routes.length) commit(stateFile, state, changes, backups, onBackup)
  return { routes: state.routes, changed: changes.map(item => item.file), unsupported, managed: managedEndpoints, backups: backups.map(({ file, original, latest }) => ({ file, original, latest })) }
}
