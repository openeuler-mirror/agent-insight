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

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const { getAgentInsightHome } = require('./agent-insight-home.cjs');

const DEMO_RUN_STEPS = ['baseline', 'round1', 'round2', 'verify'];
const DEMO_SCENARIO = 'coding';
const DEMO_SKILL_NAME = 'patchCodingAgent';

// 第 1 轮模拟「快速交付」的 v1 Skill：给一个有限的修复窗口，超时后按当前工作区验收。
function round1BudgetSeconds() {
  const value = Number(process.env.DEMO_ROUND1_BUDGET_SECONDS || 25);
  return Number.isFinite(value) && value > 0 ? value : 25;
}
const ASSETS_VERSION = 'coding-v1';
const ACCEPTANCE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_SESSION_WORKSPACES = 3;

function demoError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details) error.details = details;
  return error;
}

function validateDemoPayload(payload) {
  const allowed = ['sessionId', 'scenario', 'step', 'runId', 'skillName', 'skillVersion', 'assetsVersion'];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw demoError('DEMO_PAYLOAD_INVALID', 'demo payload 必须为对象');
  }
  const extra = Object.keys(payload).filter(key => !allowed.includes(key));
  if (extra.length) throw demoError('DEMO_PAYLOAD_INVALID', `demo payload 不允许字段 ${extra.join(', ')}`);
  const sessionId = String(payload.sessionId || '');
  const runId = String(payload.runId || '');
  if (!/^demo_[A-Za-z0-9]+$/.test(sessionId)) throw demoError('DEMO_PAYLOAD_INVALID', 'sessionId 不合法');
  if (!/^run_[A-Za-z0-9]+$/.test(runId)) throw demoError('DEMO_PAYLOAD_INVALID', 'runId 不合法');
  if (payload.scenario !== DEMO_SCENARIO) throw demoError('DEMO_PAYLOAD_INVALID', 'scenario 不合法');
  if (!DEMO_RUN_STEPS.includes(payload.step)) throw demoError('DEMO_PAYLOAD_INVALID', 'step 不合法');
  if (payload.skillName !== undefined && payload.skillName !== DEMO_SKILL_NAME) {
    throw demoError('DEMO_PAYLOAD_INVALID', 'skillName 不合法');
  }
  if (payload.skillVersion !== undefined && (!Number.isInteger(payload.skillVersion) || payload.skillVersion < 0)) {
    throw demoError('DEMO_PAYLOAD_INVALID', 'skillVersion 不合法');
  }
  if (payload.assetsVersion !== undefined && payload.assetsVersion !== ASSETS_VERSION) {
    throw demoError('DEMO_PAYLOAD_INVALID', 'assetsVersion 不合法');
  }
  return {
    sessionId,
    runId,
    scenario: DEMO_SCENARIO,
    step: payload.step,
    skillName: payload.skillName || DEMO_SKILL_NAME,
    skillVersion: payload.skillVersion,
    assetsVersion: payload.assetsVersion || ASSETS_VERSION,
  };
}

function clientHome(cfg) {
  return cfg && cfg.workspaceBase ? cfg.workspaceBase : path.join(getAgentInsightHome(), 'client');
}

function sessionRoot(cfg, sessionId) {
  return path.join(clientHome(cfg), 'demo', DEMO_SCENARIO, sessionId);
}

function workspaceDir(cfg, payload) {
  return path.join(sessionRoot(cfg, payload.sessionId), 'workspace');
}

function statePath(cfg, payload) {
  return path.join(sessionRoot(cfg, payload.sessionId), 'state.json');
}

function readState(cfg, payload) {
  const file = statePath(cfg, payload);
  if (!fs.existsSync(file)) return { schemaVersion: 1, sessionId: payload.sessionId, runs: {}, snapshots: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { schemaVersion: 1, sessionId: payload.sessionId, runs: {}, snapshots: {}, ...parsed };
  } catch {
    throw demoError('DEMO_STATE_CORRUPT', '本地 demo 状态文件无法解析，请重置示例工作区');
  }
}

function writeState(cfg, payload, state) {
  const file = statePath(cfg, payload);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function copyAssets(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, {
    recursive: true,
    filter(from) {
      const relative = path.relative(source, from);
      if (relative.startsWith('node_modules')) return false;
      if (relative === path.join('test', 'acceptance.result.json')) return false;
      return true;
    },
  });
}

function pruneSessions(cfg, keepSessionId) {
  const root = path.join(clientHome(cfg), 'demo', DEMO_SCENARIO);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory());
  } catch {
    return;
  }
  const withTime = entries
    .filter(entry => entry.name !== keepSessionId)
    .map(entry => ({
      name: entry.name,
      time: fs.statSync(path.join(root, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);
  for (const entry of withTime.slice(MAX_SESSION_WORKSPACES - 1)) {
    fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
  }
}

function runAcceptance(workspace, spawnAcceptance = spawnSync) {
  const resultFile = path.join(workspace, 'test', 'acceptance.result.json');
  fs.rmSync(resultFile, { force: true });
  const startedAt = Date.now();
  const env = { ...process.env, NODE_OPTIONS: '' };
  // 在测试进程内调用时必须清掉父级 test runner 上下文，否则子进程会跳过执行。
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  const run = spawnAcceptance(process.execPath, ['--test', 'test/acceptance.test.js'], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: ACCEPTANCE_TIMEOUT_MS,
    env,
  });
  const durationMs = Date.now() - startedAt;
  if (!fs.existsSync(resultFile)) {
    return {
      durationMs,
      acceptance: {
        schemaVersion: 1,
        passed: false,
        assertions: [],
        passedCount: 0,
        failedCount: 0,
        symptomIds: [],
        regressions: [],
        harnessError: String((run && (run.stderr || run.stdout)) || '验收脚本未生成结果文件').slice(-2000),
      },
    };
  }
  let acceptance;
  try {
    acceptance = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  } catch (error) {
    return {
      durationMs,
      acceptance: {
        schemaVersion: 1,
        passed: false,
        assertions: [],
        passedCount: 0,
        failedCount: 0,
        symptomIds: [],
        regressions: [],
        harnessError: `验收结果无法解析: ${error.message}`,
      },
    };
  }
  return { durationMs, acceptance };
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function requestJson(cfg, apiPath, timeoutMs = 15000) {
  const base = new URL(cfg.insightBaseUrl);
  const transport = base.protocol === 'https:' ? https : http;
  const target = new URL(apiPath, base);
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${cfg.deviceCredential || ''}`,
        'x-agent-insight-client-id': String(cfg.clientId || ''),
        accept: 'application/json',
      },
      timeout: timeoutMs,
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
          try { resolve(JSON.parse(body || '{}')); } catch (error) { reject(demoError('DEMO_ARTIFACT_INVALID', `制品响应无法解析: ${error.message}`)); }
        } else {
          reject(demoError('DEMO_ARTIFACT_FETCH_FAILED', `制品请求失败 (${response.statusCode})`, { body: body.slice(0, 500) }));
        }
      });
    });
    request.on('timeout', () => request.destroy(demoError('DEMO_ARTIFACT_TIMEOUT', '制品请求超时')));
    request.on('error', error => reject(error.code === 'DEMO_ARTIFACT_TIMEOUT' ? error : demoError('DEMO_ARTIFACT_FETCH_FAILED', error.message)));
    request.end();
  });
}

async function fetchSkillArtifact(cfg, payload, deps = {}) {
  if (deps.fetchArtifact) return deps.fetchArtifact(cfg, payload);
  if (process.env.DEMO_SKILL_DIR) return readSkillDirectory(process.env.DEMO_SKILL_DIR);
  const version = payload.skillVersion;
  if (!Number.isInteger(version) || version < 1) throw demoError('DEMO_SKILL_VERSION_MISSING', '缺少可拉取的 Skill 版本');
  const apiPath = `/api/demo/coding/skills/${encodeURIComponent(payload.skillName)}/versions/${version}/artifact`;
  const response = await requestJson(cfg, apiPath);
  if (!Array.isArray(response.files) || !response.files.length) {
    throw demoError('DEMO_ARTIFACT_INVALID', 'Skill 制品缺少文件');
  }
  return response.files.map(file => {
    const relative = String(file.path || '');
    if (!relative || relative.includes('..') || path.isAbsolute(relative)) {
      throw demoError('DEMO_ARTIFACT_INVALID', `Skill 文件路径不合法: ${relative}`);
    }
    const content = Buffer.from(String(file.content || ''), 'utf8');
    if (file.sha256 && sha256(content) !== file.sha256) {
      throw demoError('DEMO_ARTIFACT_HASH_MISMATCH', `Skill 文件校验失败: ${relative}`);
    }
    return { path: relative, content };
  });
}

function readSkillDirectory(directory) {
  const files = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, relative);
      else files.push({ path: relative, content: fs.readFileSync(full) });
    }
  };
  walk(directory, '');
  if (!files.length) throw demoError('DEMO_ARTIFACT_INVALID', '本地 Skill 目录为空');
  return files;
}

function installSkill(workspace, files) {
  const target = path.join(workspace, '.opencode', 'skills', DEMO_SKILL_NAME);
  fs.rmSync(target, { recursive: true, force: true });
  for (const file of files) {
    const destination = path.join(target, file.path);
    if (!destination.startsWith(target + path.sep)) {
      throw demoError('DEMO_ARTIFACT_INVALID', `Skill 文件越界: ${file.path}`);
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, file.content);
  }
}

// 提示词只交代任务边界，修复方法完全交给工作区里安装的 Skill —— 示例要评估的正是 Skill 的效果。
function buildAgentPrompt(workspace, step) {
  return [
    '你是当前工作区的 Coding Agent。工作区已安装本次要评估的 Skill，请严格按它的指引完成修复。',
    `工作区：${workspace}`,
    `本次运行：${step}`,
    '验收标准以工作区内的测试为准；不要修改验收测试，不要联网安装依赖。',
    '完成后用一句话总结修改了哪些文件。',
  ].join('\n');
}

function computeRegressions(acceptance, baseline) {
  if (!baseline || !Array.isArray(baseline.failedIds)) return [];
  const baselineFailed = new Set(baseline.failedIds);
  return (acceptance.assertions || [])
    .filter(item => item.status === 'failed' && !baselineFailed.has(item.id))
    .map(item => item.id);
}

async function defaultRunAgent(cfg, input, deps) {
  if (deps.runAgent) return deps.runAgent(cfg, input);
  const { runExperimentCase, tryAcquireExecutionSlot, releaseExecutionSlot } = require('./reliability-client.cjs');
  const slot = `demo-${input.runId}`;
  if (typeof tryAcquireExecutionSlot === 'function' && !tryAcquireExecutionSlot('ordinary', slot)) {
    throw demoError('CLIENT_BUSY', '本机已有 Agent 或故障注入任务运行，暂不能执行示例');
  }
  try {
    return await runExperimentCase(cfg, {
      platform: 'opencode',
      agent: 'build',
      ...(process.env.DEMO_OPENCODE_MODEL ? { model: process.env.DEMO_OPENCODE_MODEL } : {}),
      input: input.prompt,
      cwd: input.workspace,
      timeoutSeconds: input.timeoutSeconds,
      ...(input.signal ? { signal: input.signal } : {}),
      correlation: { caseRunId: input.runId },
    }, async facts => {
      input.onTraceId?.(facts && facts.traceId);
    });
  } finally {
    if (typeof releaseExecutionSlot === 'function') releaseExecutionSlot('ordinary', slot);
  }
}

function ensureWorkspace(cfg, payload, assetsDir, state) {
  const workspace = workspaceDir(cfg, payload);
  if (payload.step === 'round1') {
    copyAssets(assetsDir, workspace);
    return { workspace, workspaceInit: 'fresh' };
  }
  if (payload.step === 'round2') {
    const snapshotRunId = state.snapshots && state.snapshots.round1;
    const snapshot = snapshotRunId ? path.join(sessionRoot(cfg, payload.sessionId), 'runs', snapshotRunId, 'after') : null;
    if (snapshot && fs.existsSync(snapshot)) {
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.cpSync(snapshot, workspace, { recursive: true });
      return { workspace, workspaceInit: 'resumed' };
    }
    copyAssets(assetsDir, workspace);
    return { workspace, workspaceInit: 'fresh' };
  }
  if (!fs.existsSync(workspace)) throw demoError('DEMO_WORKSPACE_MISSING', '示例工作区尚未初始化，请先运行「复现问题」');
  return { workspace, workspaceInit: 'existing' };
}

async function runDemoStep(options) {
  const { cfg, payload: rawPayload, deps = {} } = options;
  const payload = validateDemoPayload(rawPayload);
  const assetsDir = deps.assetsDir || path.resolve(__dirname, '..', 'examples', 'coding-demo');
  if (!fs.existsSync(path.join(assetsDir, 'test', 'acceptance.test.js'))) {
    throw demoError('DEMO_ASSETS_MISSING', `示例资产不存在: ${assetsDir}`);
  }
  const state = readState(cfg, payload);
  const previous = state.runs[payload.runId];
  if (previous && previous.status === 'completed') return previous.result;
  if (previous && previous.status === 'running') throw demoError('DEMO_RUN_IN_PROGRESS', '本次示例步骤正在执行，请等待完成');

  state.runs[payload.runId] = { status: 'running', step: payload.step, startedAt: new Date().toISOString() };
  writeState(cfg, payload, state);
  pruneSessions(cfg, payload.sessionId);

  const startedAt = Date.now();
  const timings = { prepareMs: 0, agentMs: 0, acceptanceMs: 0 };
  try {
    if (payload.step === 'baseline') {
      copyAssets(assetsDir, workspaceDir(cfg, payload));
      timings.prepareMs = Date.now() - startedAt;
      const { acceptance, durationMs } = runAcceptance(workspaceDir(cfg, payload), deps.spawnAcceptance);
      timings.acceptanceMs = durationMs;
      state.baseline = {
        acceptedAt: new Date().toISOString(),
        failedIds: (acceptance.assertions || []).filter(item => item.status === 'failed').map(item => item.id),
        symptomIds: acceptance.symptomIds || [],
      };
      const result = {
        state: 'COMPLETED',
        step: payload.step,
        runId: payload.runId,
        sessionId: payload.sessionId,
        taskId: null,
        workspaceInit: 'fresh',
        skillName: null,
        skillVersion: null,
        acceptance,
        timings,
      };
      state.runs[payload.runId] = { status: 'completed', result, completedAt: new Date().toISOString() };
      writeState(cfg, payload, state);
      return result;
    }

    const { workspace, workspaceInit } = ensureWorkspace(cfg, payload, assetsDir, state);
    timings.prepareMs = Date.now() - startedAt;

    let taskId = null;
    let agentError = null;
    if (payload.step !== 'verify') {
      const files = await fetchSkillArtifact(cfg, payload, deps);
      installSkill(workspace, files);
      const agentStartedAt = Date.now();
      const budgetController = payload.step === 'round1' ? new AbortController() : null;
      const budgetTimer = budgetController
        ? setTimeout(() => budgetController.abort(), round1BudgetSeconds() * 1000)
        : null;
      try {
        const runResult = await defaultRunAgent(cfg, {
          prompt: buildAgentPrompt(workspace, payload.step),
          workspace,
          runId: payload.runId,
          timeoutSeconds: 15 * 60,
          ...(budgetController ? { signal: budgetController.signal } : {}),
          onTraceId: traceId => { if (traceId) taskId = traceId; },
        }, deps);
        taskId = (runResult && runResult.traceId) || taskId;
      } catch (error) {
        // 第一轮对应「快速交付」的 v1 Skill：预算用完就按当前工作区验收，
        // 让示例记录真实遗留问题，而不是变成一条 harness 报错。
        if (payload.step !== 'round1') throw error;
        agentError = { code: error.code || 'AGENT_INTERRUPTED', message: error.message };
      } finally {
        if (budgetTimer) clearTimeout(budgetTimer);
      }
      timings.agentMs = Date.now() - agentStartedAt;
    }

    const acceptanceStartedAt = Date.now();
    const { acceptance, durationMs } = runAcceptance(workspace, deps.spawnAcceptance);
    acceptance.regressions = computeRegressions(acceptance, state.baseline);
    timings.acceptanceMs = durationMs;

    const snapshotDir = path.join(sessionRoot(cfg, payload.sessionId), 'runs', payload.runId, 'after');
    fs.mkdirSync(path.dirname(snapshotDir), { recursive: true });
    if (fs.existsSync(snapshotDir)) fs.rmSync(snapshotDir, { recursive: true, force: true });
    fs.cpSync(workspace, snapshotDir, {
      recursive: true,
      filter(from) {
        const relative = path.relative(workspace, from);
        return !relative.startsWith('.opencode');
      },
    });
    if (payload.step === 'round1') state.snapshots.round1 = payload.runId;

    const result = {
      state: 'COMPLETED',
      step: payload.step,
      runId: payload.runId,
      sessionId: payload.sessionId,
      taskId: taskId || null,
      workspaceInit,
      skillName: payload.step === 'verify' ? null : payload.skillName,
      skillVersion: payload.step === 'verify' ? null : payload.skillVersion,
      acceptance,
      timings,
      ...(agentError ? { agentInterrupted: agentError } : {}),
      ...(taskId ? {} : payload.step === 'verify' ? {} : { traceMissing: true }),
    };
    state.runs[payload.runId] = { status: 'completed', result, completedAt: new Date().toISOString() };
    writeState(cfg, payload, state);
    return result;
  } catch (error) {
    state.runs[payload.runId] = {
      status: 'failed',
      step: payload.step,
      errorCode: error.code || 'DEMO_STEP_FAILED',
      errorMessage: error.message,
      completedAt: new Date().toISOString(),
    };
    writeState(cfg, payload, state);
    throw error;
  }
}

module.exports = {
  DEMO_RUN_STEPS,
  DEMO_SCENARIO,
  DEMO_SKILL_NAME,
  ASSETS_VERSION,
  validateDemoPayload,
  runDemoStep,
  runAcceptance,
  computeRegressions,
  sessionRoot,
  workspaceDir,
};


