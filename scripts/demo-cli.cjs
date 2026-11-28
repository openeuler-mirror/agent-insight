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

'use strict';

const http = require('node:http');
const https = require('node:https');
const { runDemoStep } = require('./demo-executor.cjs');

function postJson(cfg, apiPath, body, timeoutMs = 15000) {
  const base = new URL(cfg.insightBaseUrl);
  const transport = base.protocol === 'https:' ? https : http;
  const target = new URL(apiPath, base);
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${cfg.deviceCredential || ''}`,
        'x-agent-insight-client-id': String(cfg.clientId || ''),
        'content-type': 'application/json',
      },
      timeout: timeoutMs,
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => {
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
          try { resolve(JSON.parse(text || '{}')); } catch { resolve({}); }
        } else {
          reject(new Error(`结果回报失败 (${response.statusCode}): ${text.slice(0, 500)}`));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('结果回报超时')));
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数 ${token} 缺少值`);
    options[key] = value;
    index += 1;
  }
  return options;
}

async function run() {
  const options = parseArgs(process.argv.slice(2));
  const sessionId = String(options.session || '').trim();
  const step = String(options.step || '').trim();
  if (!sessionId || !step) {
    throw new Error('用法: agent-insight demo coding --session <sessionId> --step <baseline|round1|round2|verify> [--skill-version <n>]');
  }
  const { loadConfig } = require('./reliability-client.cjs');
  const loaded = loadConfig();
  if (!loaded || !loaded.deviceCredential) {
    throw new Error('本机尚未注册客户端，请先在「配置 → 客户端安装」完成安装');
  }
  const cfg = {
    ...loaded,
    ...(options.server ? { insightBaseUrl: options.server } : {}),
  };
  const skillVersion = options['skill-version'] !== undefined
    ? Number(options['skill-version'])
    : Number(process.env.DEMO_SKILL_VERSION || 1);
  const runId = options.run
    ? String(options.run)
    : `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    sessionId,
    scenario: 'coding',
    step,
    runId,
    skillName: 'patchCodingAgent',
    ...(step === 'baseline' || step === 'verify' ? {} : { skillVersion }),
    assetsVersion: 'coding-v1',
  };
  const result = await runDemoStep({ cfg, payload });
  await postJson(cfg, `/api/demo/coding/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/report`, { result })
    .catch(error => {
      console.error(`[demo] ${error.message}`);
      process.exitCode = 3;
    });
  console.log(JSON.stringify({ ok: true, step, runId, taskId: result.taskId, acceptance: result.acceptance }, null, 2));
  if (!result.acceptance.passed) process.exitCode = 2;
}

module.exports = { run, parseArgs };
