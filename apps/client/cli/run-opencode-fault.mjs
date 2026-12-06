#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { runOpenCodeFault } from '../src/capabilities/ras/opencode-reliability.mjs';
import { createThinkingLoopDetector } from '../src/capabilities/ras/opencode-thinking-loop.mjs';

const failure = reason => new Error('OPENCODE_FAULT_' + reason);
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

async function loadConfig(signal) {
  const directory = process.env.DEVICE_RAS_CONFIG_DIRECTORY;
  if (!directory || !isAbsolute(directory)) throw failure('RAS_CONFIG_REQUIRED');
  const data = await readFile(join(directory, 'opencode.json'));
  if (data.length > 128 * 1024) throw failure('RAS_CONFIG_INVALID');
  const config = JSON.parse(data.toString('utf8'));
  createThinkingLoopDetector(config);
  const receipt = await readFile(join(directory, 'opencode.receipt.json'), 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (receipt && (receipt.platform !== 'opencode' || !idPattern.test(receipt.clientId) ||
      !/^[A-Za-z0-9@._-]{1,256}$/.test(receipt.configVersion) ||
      receipt.checksum !== 'sha256:' + createHash('sha256').update(data).digest('hex'))) {
    throw failure('RAS_CONFIG_RECEIPT_INVALID');
  }
  const { DEVICE_CLIENT_URL: address, DEVICE_CLIENT_TOKEN: token, DEVICE_CLIENT_ID: clientId } = process.env;
  const socketAck = process.env.DEVICE_RAS_ACK_VIA_SOCKET === '1';
  if (socketAck) {
    if (address || token || !receipt || !idPattern.test(receipt.configRef) || clientId && receipt.clientId !== clientId) {
      throw failure('RAS_CONFIG_REPORT_INVALID');
    }
  } else if (address || token || clientId) {
    if (!address || !token || !receipt || clientId && clientId !== receipt.clientId) throw failure('RAS_CONFIG_REPORT_INVALID');
    const url = new URL(address);
    if (url.username || url.password || url.hash || url.search || !/^[!-~]{24,512}$/.test(token) ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw failure('RAS_CONFIG_REPORT_INVALID');
    }
    const route = '/v1/projects/default/platform/reliability/clients/config-loads';
    const response = await fetch(url.href.replace(/\/$/, '') + route, {
      method: 'POST', body: JSON.stringify({ platform: 'opencode', configVersion: receipt.configVersion,
        checksum: receipt.checksum, status: 'loaded' }),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, redirect: 'error', signal,
    });
    if (!response.ok) throw failure('RAS_CONFIG_REPORT_HTTP_' + response.status);
    await response.body?.cancel();
  }
  return { config, clientId: receipt?.clientId, configLoad: socketAck ? receipt : undefined };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    platform: { type: 'string' }, agent: { type: 'string' }, model: { type: 'string' }, fault: { type: 'string' },
    submode: { type: 'string' }, prompt: { type: 'string' }, workspace: { type: 'string' },
    'output-dir': { type: 'string' }, 'run-id': { type: 'string' }, 'timeout-seconds': { type: 'string' },
    'no-auto': { type: 'boolean' },
  } });
  const { platform, fault, submode, workspace, agent, model, prompt, 'output-dir': output, 'run-id': runId, 'timeout-seconds': timeout } = values;
  if (positionals.length !== 1 || positionals[0] !== 'run' || platform !== 'opencode' || fault !== 'thinking-dead-loop' || submode !== '2') {
    throw failure('SCENARIO_UNSUPPORTED');
  }
  const seconds = Number(timeout);
  const binary = process.env.OPEN_CODE_FAULT_BINARY;
  if (!values['no-auto'] || !workspace || !isAbsolute(workspace) || !output || !isAbsolute(output) ||
      !binary || !isAbsolute(binary) || !runId || !/^[a-f0-9-]{45}$/.test(runId) ||
      !agent || !prompt?.trim() || !Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw failure('ARGS_INVALID');
  const signal = AbortSignal.timeout(seconds * 1000);
  const { config, clientId, configLoad } = await loadConfig(signal);
  const report = await runOpenCodeFault({ binary, workspace, agent, model, prompt }, config, clientId, signal);
  const directory = join(output, runId);
  await mkdir(directory, { mode: 0o700 });
  const reportPath = join(directory, 'collect-result.json');
  await writeFile(reportPath + '.tmp', JSON.stringify({ ...report, configLoad }), { mode: 0o600, flag: 'wx' });
  await rename(reportPath + '.tmp', reportPath);
}

void main().catch(error => {
  const reason = error instanceof Error && /^OPENCODE_FAULT_[A-Z0-9_]+$/.test(error.message) ? error.message : 'OPENCODE_FAULT_RUN_FAILED';
  process.stderr.write(reason + '\n');
  process.exitCode = 1;
});
