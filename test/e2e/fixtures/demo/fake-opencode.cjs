#!/usr/bin/env node
'use strict';

/**
 * 仅用于 E2E 的 OpenCode 替身：
 * - 响应 --version / run --help，让 inspectOpencodeRuntime 认为运行时可执行；
 * - 读取 stdin 的步骤标记，把对应补丁覆盖到工作区 src；
 * - 按真实插件协议写 event 文件，让 reliability-client 的事件监测与 Trace 关联路径生效。
 */

const fs = require('node:fs');
const path = require('node:path');

function appendEvent(frame) {
  const token = process.env.AGENT_INSIGHT_EVENT_TOKEN;
  const file = process.env.AGENT_INSIGHT_EVENT_FILE;
  if (!token || !file) return;
  fs.appendFileSync(file, `${JSON.stringify({ protocol: 1, token, ...frame })}\n`);
}

function patchDirFor(prompt) {
  const fixtures = process.env.DEMO_FAKE_FIXTURES || '';
  if (!fixtures) return null;
  if (prompt.includes('round1')) return path.join(fixtures, 'round1', 'src');
  if (prompt.includes('round2')) return path.join(fixtures, 'reference', 'src');
  return null;
}

function applyPatch(prompt) {
  const dir = patchDirFor(prompt);
  if (!dir || !fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    fs.copyFileSync(path.join(dir, name), path.join(process.cwd(), 'src', name));
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--version')) {
    process.stdout.write('1.0.0\n');
    return;
  }
  if (args[0] === 'debug' && args[1] === 'config') {
    process.stdout.write(process.env.OPENCODE_CONFIG_CONTENT || '{}');
    return;
  }
  if (args[0] === 'run' && args.includes('--help')) {
    process.stdout.write('Usage: opencode run --format json --agent <name> [--model <id>] [--title <id>]\n  --format  json output\n  --agent   agent name\n  --model   model id\n  --title   session title\n');
    return;
  }
  if (args[0] !== 'run') {
    process.stderr.write(`unsupported: ${args.join(' ')}\n`);
    process.exitCode = 1;
    return;
  }
  let prompt = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { prompt += chunk; });
  process.stdin.on('end', () => {
    const sessionId = `ses_fake_${Date.now().toString(36)}`;
    appendEvent({ kind: 'ready' });
    appendEvent({ kind: 'session', sessionId });
    appendEvent({ kind: 'model', sessionId, model: 'fake/fake-model' });
    appendEvent({ kind: 'event', sessionId, signal: { type: 'text', part: { text: '[activity]' } } });
    applyPatch(prompt);
    appendEvent({ kind: 'finished', sessionId });
    process.stdout.write(`${JSON.stringify({ sessionID: sessionId, type: 'done' })}\n`);
  });
}

main();
