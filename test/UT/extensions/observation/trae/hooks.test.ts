import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

const collector = resolve('extensions/observation/agent-runtimes/trae');

function sandbox(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'trae-hook-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const insight = join(root, 'insight');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH, HOME: home, AGENT_INSIGHT_HOME: insight,
    TMPDIR: root, TRAE_TOOL_STATE_DIR: join(root, 'tools'), TRAE_SUBAGENT_STATE_FILE: join(root, 'agents.json'),
  };
  return { home, insight, env };
}

function runHook(root: string, env: NodeJS.ProcessEnv, name: string, input: object) {
  const inputPath = join(root, 'hook-input.json');
  writeFileSync(inputPath, JSON.stringify(input));
  const fd = openSync(inputPath, 'r');
  try {
    return execFileSync('bash', [join(collector, 'hooks', 'scripts', name + '.sh')], {
      stdio: [fd, 'pipe', 'pipe'], env, encoding: 'utf8', timeout: 5000,
    });
  } finally {
    closeSync(fd);
  }
}

test('Trae hooks keep valid UTC time, redact content and preserve tool and subagent metadata', t => {
  const { home, insight, env } = sandbox(t);
  const run = (name: string, input: object) => runHook(home, env, name, { session_id: 'run', cwd: insight, ...input });
  run('session-start', { agent_type: 'solo_agent' });
  const call = { tool_use_id: 'one', tool_name: 'Read', llm_tool_name: 'Read',
    agent_type: 'explore_agent', agent_id: 'child', tool_input: { file_path: 'a.txt', api_key: 'fake-secret' } };
  const reply = run('pre-tool-use', call);
  assert.equal(JSON.parse(reply.trim().split('\n').at(-1)!).hookSpecificOutput.permissionDecision, 'allow');
  run('post-tool-use', { ...call, tool_response: { text: 'file body', token: 'fake-secret' } });
  const spool = join(insight, 'otel_data', 'trae');
  const entries = readdirSync(spool, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.jsonl'))
    .flatMap(name => readFileSync(join(spool, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
  assert.equal(entries.length, 3);
  for (const { t } of entries) assert.equal(new Date(t).toISOString(), t);
  assert.equal(entries.find(entry => entry.kind === 'tool.call.start').payload.subagentId, 'child');
  assert.equal(entries.find(entry => entry.kind === 'tool.call.end').payload.toolResponse.text, 'file body');
  assert.ok(!JSON.stringify(entries).includes('fake-secret'));
});

test('Trae setup preserves custom hooks and updates its own registrations idempotently', t => {
  const { home, insight, env } = sandbox(t);
  const config = join(home, '.trae-cn', 'hooks.json');
  mkdirSync(join(home, '.trae-cn'));
  const custom = { type: 'command', command: 'echo custom' };
  const previousHome = join(home, 'previous Agent Insight');
  const oldDefault = { type: 'command', command: `bash "${join(home, '.agent-insight/trae-hooks/scripts/pre-tool-use.sh')}"` };
  const oldCustom = { type: 'command', command: `bash "${join(previousHome, 'trae-hooks/scripts/prompt-submit.sh')}"` };
  writeFileSync(join(home, '.trae-cn', 'agent-insight-trae-directory.json'), JSON.stringify({ directory: previousHome }));
  writeFileSync(config, JSON.stringify({ version: 1, customOption: true, hooks: {
    PreToolUse: [{ matcher: 'Read', hooks: [custom, oldDefault] }], UserPromptSubmit: [{ hooks: [oldCustom] }],
  } }));
  for (let i = 0; i < 2; i++) execFileSync('bash', [join(collector, 'setup.sh')], { env, stdio: 'pipe', timeout: 5000 });
  const saved = JSON.parse(readFileSync(config, 'utf8'));
  assert.equal(saved.customOption, true);
  assert.deepEqual(saved.hooks.PreToolUse[0], { matcher: 'Read', hooks: [custom] });
  assert.equal(saved.hooks.PreToolUse.length, 2);
  assert.match(saved.hooks.PreToolUse[1].hooks[0].command, /pre-tool-use\.sh/);
  assert.equal(saved.hooks.UserPromptSubmit.length, 1);
  assert.match(saved.hooks.UserPromptSubmit[0].hooks[0].command, /prompt-submit\.sh/);
  assert.ok(readFileSync(join(insight, 'trae-hooks', 'lib', 'capture.py'), 'utf8').length);
});

test('Trae compacts large bodies, bounds the queue, and reclaims an acknowledged old session', t => {
  const { home, insight, env } = sandbox(t);
  const post = (sessionId: string, size: number) => runHook(home, { ...env, AGENT_INSIGHT_TRAE_SPOOL_MAX_BYTES: '8192' },
    'post-tool-use', { session_id: sessionId, tool_use_id: 'tool', tool_name: 'Read',
      tool_response: { text: Array(30).fill('x'.repeat(size)) } });
  const queue = join(insight, 'otel_data', 'trae', 'queue');
  const files = () => readdirSync(queue).filter(name => name.endsWith('.jsonl')).map(name => join(queue, name));
  post('first', 1000);
  const [first] = files();
  const event = JSON.parse(readFileSync(first, 'utf8'));
  assert.equal(event.payload.captureTruncated, true);
  assert.equal(event.payload.toolName, 'Read');
  assert.equal(event.payload.toolResponse, undefined);
  post('unconfirmed', 300);
  const previousTime = new Date(Date.now() - 2 * 86400000);
  for (const file of files()) utimesSync(file, previousTime, previousTime);
  const info = statSync(first);
  writeFileSync(first.replace('.jsonl', '.ack'), `${info.ino}:${info.size}`);
  for (let i = 0; i < 10; i++) post('after-' + i, 300);
  const remaining = files();
  assert.ok(!remaining.includes(first));
  assert.ok(remaining.reduce((size, file) => size + statSync(file).size, 0) <= 8192);
  assert.ok(remaining.some(file => readFileSync(file, 'utf8').includes('"sessionID":"unconfirmed"')));
});

test('Trae archives Skill details and MCP errors', t => {
  const { home, insight, env } = sandbox(t);
  runHook(home, env, 'post-tool-use', {
    session_id: 'tool-kinds', tool_use_id: 'skill', tool_name: 'Skill', tool_input: { name: 'demo' },
    tool_response: { skill_detail: '版本：2.1', skill_path: 'skills/demo/SKILL.md', skill_type: 'local' },
  });
  runHook(home, env, 'post-tool-use', {
    session_id: 'tool-kinds', tool_use_id: 'mcp', tool_name: 'mcp__demo__search', tool_input: {},
    tool_response: { status: 'failed', isError: true, content: [{ type: 'text', text: 'Could not connect' }] },
  });
  const queue = join(insight, 'otel_data', 'trae', 'queue');
  const name = readdirSync(queue).find(name => name.endsWith('.jsonl'))!;
  const events = readFileSync(join(queue, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const skill = events.find(event => event.kind === 'skill.call.end');
  assert.equal(skill.payload.skillName, 'demo');
  assert.equal(skill.payload.skillVersion, '2.1');
  const mcp = events.find(event => event.kind === 'mcp.call.end');
  assert.equal(mcp.payload.serverName, 'demo');
  assert.equal(mcp.payload.toolName, 'search');
  assert.equal(mcp.payload.error, 'Could not connect');
});
