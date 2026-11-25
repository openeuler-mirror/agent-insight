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
const { execFileSync } = require('node:child_process');

function buildAutoGenPackages(packageRoot = path.resolve(__dirname, '..')) {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(python, [path.join(packageRoot, 'scripts/autogen_trace/build_wheels.py')], {
    cwd: packageRoot,
    stdio: 'inherit',
  });
}

if (require.main === module) {
  try {
    buildAutoGenPackages();
  } catch (error) {
    console.error('AutoGen installation package build failed. Python >=3.11 with venv and access to the configured Python package index are required.');
    process.exitCode = error.status || 1;
  }
}

module.exports = { buildAutoGenPackages };
