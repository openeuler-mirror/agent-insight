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

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const qwenHome = join(homedir(), '.qwen');
const qwenSettingsPath = join(qwenHome, 'settings.json');
const qwenEnvPath = join(qwenHome, '.env');

function assignment(line) {
  return line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
}

function parseEnvironment(contents) {
  return Object.fromEntries(contents.split(/\r?\n/).flatMap(line => {
    const entry = assignment(line);
    return entry ? [[entry[1], entry[2].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2')]] : [];
  }));
}

function capturePair() {
  const input = process.env.AGENT_INSIGHT_OTLP_TRACES_URL;
  const endpoint = input && URL.canParse(input) ? new URL(input) : undefined;
  const origin = process.env.AGENT_INSIGHT_PLATFORM_URL;
  const key = process.env.AGENT_INSIGHT_CAPTURE_TOKEN || process.env.AGENT_INSIGHT_API_KEY;
  const loopback = endpoint && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if (!endpoint || !/^\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/otlp\/v1\/traces$/.test(endpoint.pathname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) ||
      (origin && (!URL.canParse(origin) || endpoint.origin !== new URL(origin).origin))) {
    throw new Error('Provide the full project OTLP Trace endpoint supplied by the Agent Insight installer.');
  }
  if (!key || !/^[A-Za-z0-9._~+/-]+=*$/.test(key)) throw new Error('The Agent Insight capture credential is missing or invalid.');
  return { endpoint: endpoint.href, header: 'authorization=' + encodeURIComponent('Bearer ' + key) };
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}

async function savePrivate(file, content) {
  const staging = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(staging, content, { mode: 0o600, flag: 'wx' });
    await rename(staging, file);
  } finally {
    await rm(staging, { force: true });
  }
}

function isLegacyCollectorHook(hook) {
  const name = String(hook?.name || '');
  const command = String(hook?.command || '').replaceAll('\\', '/').toLowerCase();
  return name.startsWith('agent-insight-qwencode-') || command.includes('qwencode-collector/index.mjs');
}

export function removeLegacyCollectorHooks(settings) {
  const next = structuredClone(settings);
  if (!next?.hooks || typeof next.hooks !== 'object' || Array.isArray(next.hooks)) return next;
  for (const [event, groups] of Object.entries(next.hooks)) {
    if (!Array.isArray(groups)) continue;
    const remaining = groups.flatMap(group => {
      if (!Array.isArray(group?.hooks)) return [group];
      const hooks = group.hooks.filter(hook => !isLegacyCollectorHook(hook));
      if (hooks.length === group.hooks.length) return [group];
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (groups.length && !remaining.length) delete next.hooks[event];
    else next.hooks[event] = remaining;
  }
  if (Object.keys(next.hooks).length === 0 && Object.keys(settings.hooks).length) delete next.hooks;
  return next;
}

function composeEnvironment(contents, existing, { endpoint, header }) {
  const updates = new Map(Object.entries({
    QWEN_TELEMETRY_ENABLED: 'true',
    QWEN_TELEMETRY_OTLP_PROTOCOL: 'http',
    QWEN_TELEMETRY_OTLP_TRACES_ENDPOINT: endpoint,
    QWEN_TELEMETRY_OTLP_LOGS_ENDPOINT: endpoint.replace(/\/traces$/, '/logs'),
    QWEN_TELEMETRY_INCLUDE_SENSITIVE_SPAN_ATTRIBUTES: 'true',
    OTEL_EXPORTER_OTLP_TRACES_HEADERS: header,
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: header,
    OTEL_SERVICE_NAME: 'qwencode',
  }));
  const legacy = existing.OTEL_SERVICE_NAME === 'qwencode' && /\/api\/ingest\/otel\/v1\/traces\/?$/.test(existing.QWEN_TELEMETRY_OTLP_TRACES_ENDPOINT ?? '');
  const legacyHeaders = legacy && existing.OTEL_EXPORTER_OTLP_HEADERS;
  const headers = legacyHeaders ? legacyHeaders.split(',').filter(value => !/^\s*x-witty-api-key\s*=/i.test(value)).join(',') : undefined;
  let replacedLegacyHeader = false;
  const retained = contents.split(/\r?\n/).flatMap(line => {
    const name = assignment(line)?.[1];
    if (name === 'OTEL_EXPORTER_OTLP_HEADERS' && headers !== undefined) {
      if (replacedLegacyHeader) return [];
      replacedLegacyHeader = true;
      return headers ? [`${name}=${headers}`] : [];
    }
    return updates.has(name) ? [] : [line];
  });
  while (retained.at(-1) === '') retained.pop();
  for (const [name, value] of updates) if (value) retained.push(`${name}=${value}`);
  return retained.join('\n') + '\n';
}

export async function installCollector() {
  const pair = capturePair();
  const [rawSettings, rawEnvironment] = await Promise.all([readOptional(qwenSettingsPath), readOptional(qwenEnvPath)]);
  let settings = {};
  if (rawSettings) {
    try { settings = JSON.parse(rawSettings.replace(/^\uFEFF/, '')); }
    catch (error) { throw new Error(`Cannot configure native telemetry: ${qwenSettingsPath} contains invalid JSON.`, { cause: error }); }
  }
  const next = removeLegacyCollectorHooks(settings);
  const existing = parseEnvironment(rawEnvironment);
  await mkdir(qwenHome, { recursive: true, mode: 0o700 });
  if (JSON.stringify(settings) !== JSON.stringify(next)) {
    await savePrivate(qwenSettingsPath + '.agent-insight-backup-' + randomUUID() + '.json', rawSettings);
    await savePrivate(qwenSettingsPath, JSON.stringify(next, null, 2) + '\n');
  }
  await savePrivate(qwenEnvPath, composeEnvironment(rawEnvironment, existing, pair));
  if (existing.QWEN_TELEMETRY_OUTFILE || settings?.telemetry?.outfile || process.env.QWEN_TELEMETRY_OUTFILE) {
    process.stdout.write('Qwen Code native OTLP settings saved. Qwen Code uses its configured telemetry file until that setting is cleared.\n');
  } else {
    process.stdout.write('Qwen Code native OTLP configured. Restart Qwen Code to start reporting.\n');
  }
}
