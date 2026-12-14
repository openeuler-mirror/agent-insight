// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use strict'

function sourceUrl(value) {
  if (value === '') return true
  if (typeof value !== 'string' || !/^https?:\/\//.test(value) || /[\s?#]/.test(value)) return false
  try {
    const url = new URL(value)
    return Boolean(url.hostname && !url.username && !url.password)
  } catch { return false }
}

function datasetMirrors(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([hub, rule]) => {
    if (!/^[\w.-]+\/[\w.-]+$/.test(hub) || !rule || typeof rule !== 'object' || Array.isArray(rule)) return false
    return Object.entries(rule).every(([key, entry]) => {
      if (key === 'githubRawTemplate') {
        if (typeof entry !== 'string' || !entry.startsWith('https://') || !sourceUrl(entry)) return false
        const fields = entry.match(/\{[^{}]*\}/g) || []
        return !/[{}]/.test(new URL(entry).host) && !/[{}]/.test(entry.replace(/\{\w+\}/g, ''))
          && fields.sort().join() === '{commit},{owner},{path},{repo}'
      }
      return key === 'dockerImageRepositories' && Array.isArray(entry) && entry.every(item =>
        typeof item === 'string' && /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+$/.test(item))
    })
  })
}

function packageEnvironment(common) {
  const env = {}
  if (common.pypiIndexUrl) {
    env.PIP_INDEX_URL = common.pypiIndexUrl
    env.UV_DEFAULT_INDEX = common.pypiIndexUrl
  }
  if (common.uvReleaseBaseUrl) env.UV_INSTALLER_GITHUB_BASE_URL = common.uvReleaseBaseUrl
  if (common.pythonInstallMirror) env.UV_PYTHON_INSTALL_MIRROR = common.pythonInstallMirror
  return env
}

module.exports = { sourceUrl, datasetMirrors, packageEnvironment }

if (require.main === module) {
  const { mirrors } = require('./index.cjs').loadProjectConfig('executor')
  const hub = (process.argv[2] || '').split('@')[0]
  process.stdout.write(JSON.stringify({
    env: packageEnvironment(mirrors.common),
    legacyIndex: mirrors.common.pypiIndexUrl === null,
    dataset: Object.hasOwn(mirrors.datasets, hub) ? mirrors.datasets[hub] : {},
  }))
}
