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
/* eslint-disable @typescript-eslint/no-require-imports -- npm hooks run as CommonJS without a TypeScript loader */

const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

function checkAutoGenPackages(packageRoot = path.resolve(__dirname, '..')) {
  const directory = path.join(packageRoot, 'public/autogen/packages');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const source = fs.readFileSync(path.join(packageRoot, 'scripts/autogen_trace/pyproject.toml'), 'utf8');
  const version = source.match(/^version\s*=\s*["']([^"']+)["']/m)?.[1];
  const artifact = manifest.artifacts?.[0];
  if (!version || !/^\d+\.\d+\.\d+$/.test(version) || manifest.schema !== 1 || manifest.version !== version
      || manifest.artifacts.length !== 1 || artifact?.distribution !== 'agent-insight-autogen'
      || artifact.version !== version || artifact.filename !== `agent_insight_autogen-${version}-py3-none-any.whl`
      || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
    throw new Error('Invalid AutoGen installation manifest');
  }
  const wheel = fs.readFileSync(path.join(directory, version, artifact.filename));
  if (createHash('sha256').update(wheel).digest('hex') !== artifact.sha256) {
    throw new Error('AutoGen wheel SHA-256 mismatch');
  }
}

function buildAutoGenPackages(packageRoot = path.resolve(__dirname, '..')) {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(python, [path.join(packageRoot, 'scripts/autogen_trace/build_wheels.py')], {
    cwd: packageRoot,
    stdio: 'inherit',
  });
  checkAutoGenPackages(packageRoot);
}

if (require.main === module) {
  try {
    if (process.argv.includes('--optional')) {
      try {
        checkAutoGenPackages();
      } catch {
        console.warn('AutoGen installation packages are unavailable or invalid. Web startup/build can continue. To enable SDK downloads, run node scripts/build-autogen-packages.cjs (Python >=3.11 with venv and package-index access required).');
      }
    } else if (process.argv.includes('--check')) {
      checkAutoGenPackages();
    } else {
      buildAutoGenPackages();
    }
  } catch (error) {
    console.error('AutoGen installation package build/validation failed:', error.message);
    if (!process.argv.includes('--check')) {
      console.error('Building requires Python >=3.11 with venv and access to the configured Python package index.');
    }
    process.exitCode = error.status || 1;
  }
}

module.exports = { buildAutoGenPackages, checkAutoGenPackages };
