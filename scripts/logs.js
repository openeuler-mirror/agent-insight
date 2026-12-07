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


const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const { getDataRoot } = require('./utils')

/**
 * Resolve the server log written by `agent-insight start`.
 * `start.js` writes to `getDataRoot()/server.log`; older setups (and manual
 * source runs) may still have `./server.log`. Prefer the data root, then fall
 * back to cwd, and report the data-root path when neither exists.
 */
function resolveLogPath() {
  const dataRootLog = path.join(getDataRoot(), 'server.log')
  if (fs.existsSync(dataRootLog)) return dataRootLog
  const cwdLog = path.join(process.cwd(), 'server.log')
  if (fs.existsSync(cwdLog)) return cwdLog
  return dataRootLog
}

async function run(_options) {
  const logPath = resolveLogPath()
  
  if (!fs.existsSync(logPath)) {
    console.log('No log file found. The service may not have been started yet.')
    return
  }
  
  console.log('=== Skill-Insight Service Logs ===\n')
  console.log('Press Ctrl+C to exit\n')
  
  const tail = spawn('tail', ['-f', logPath], { stdio: 'inherit' })
  
  tail.on('error', (error) => {
    console.error('Failed to tail tail log file:', error.message)
    console.log('\nYou can view the log file directly:')
    console.log(`  cat ${logPath}`)
    process.exit(1)
  })
  
  process.on('SIGINT', () => {
    tail.kill()
    process.exit(0)
  })
  
  process.on('SIGTERM', () => {
    tail.kill()
    process.exit(0)
  })
}

module.exports = { run, resolveLogPath }
