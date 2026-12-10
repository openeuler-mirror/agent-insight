import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { CodingDemoSandboxUnavailable, codingDemoAcceptanceArgs, codingDemoHostSandbox, codingDemoSupported,
  createCodingDemoHandler, hostSandboxAvailable } from '../../../../apps/client/src/handlers/coding-demo';
import { codingDemoCapability, codingDemoFiles } from '../../../../packages/core/foundation/device-protocol/coding-demo';

test('Coding Demo runs the real baseline harness and rejects unexpected workspace paths', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'native-coding-demo-'));
  const handler = createCodingDemoHandler({ stateDirectory, binary: process.execPath });
  const sessionId = 'demo_' + 'a'.repeat(24);
  const runId = 'run_' + 'b'.repeat(24);
  const files = Object.fromEntries(await Promise.all(codingDemoFiles.map(async name =>
    [name, await readFile('example/coding-demo/' + name, 'utf8')])));
  const command = {
    ...codingDemoCapability, messageId: runId, attempt: 1, correlationId: sessionId,
    payload: { projectId: 'demo-project', id: 'test-input', revision: '1', digest: 'sha256:' + '1'.repeat(64), sizeBytes: 1 },
    input: { sessionId, runId, step: 'baseline', traceId: '2'.repeat(32), files },
  };
  const result = await handler.execute(command) as { outcome: string; acceptance?: { failedCount: number; symptomIds: string[] };
    error?: { code: string } };
  if (!hostSandboxAvailable()) {
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error?.code, 'DEVICE_DEMO_SANDBOX_UNAVAILABLE');
    return;
  }
  assert.equal(result.outcome, 'processed');
  assert.equal(result.acceptance?.failedCount, 4);
  assert.equal(result.acceptance?.symptomIds.length, 4);
  const invalid = await handler.execute({ ...command, input: { ...command.input, files: { ...files, '../outside': 'invalid' } } }) as { outcome: string };
  assert.equal(invalid.outcome, 'failed');
});

test('host sandbox selects a platform encoder or refuses to run', () => {
  if (process.platform === 'darwin') {
    assert.equal(hostSandboxAvailable(), true);
    const sandbox = codingDemoHostSandbox('/tmp/verify', process.execPath, ['--test', 'x']);
    assert.equal(sandbox.command, '/usr/bin/sandbox-exec');
    assert.match(sandbox.args[1], /\(deny network\*\)/);
  } else if (process.platform === 'linux') {
    if (hostSandboxAvailable()) {
      assert.equal(codingDemoHostSandbox('/tmp/verify', process.execPath, ['--test']).command, 'bwrap');
    } else {
      assert.throws(() => codingDemoHostSandbox('/tmp/verify', process.execPath, ['--test']), CodingDemoSandboxUnavailable);
    }
  } else {
    assert.throws(() => codingDemoHostSandbox('/tmp/verify', process.execPath, ['--test']), CodingDemoSandboxUnavailable);
  }
});

test('a device advertises the demo capability only when the acceptance sandbox is available', () => {
  assert.equal(codingDemoSupported(), hostSandboxAvailable());
});

test('macOS host sandbox denies reads outside the verification directory', { skip: process.platform !== 'darwin' }, async () => {
  const run = promisify(execFile);
  const root = await mkdtemp(join(tmpdir(), 'coding-demo-sandbox-'));
  await mkdir(join(root, 'verify'));
  const verification = await realpath(join(root, 'verify'));
  await writeFile(join(verification, 'inside.txt'), 'inside');
  const outside = join(root, 'outside.txt');
  await writeFile(outside, 'outside');
  const inside = codingDemoHostSandbox(verification, process.execPath,
    ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(verification, 'inside.txt'))}, 'utf8'))`]);
  assert.equal((await run(inside.command, inside.args, { cwd: verification })).stdout, 'inside');
  const denied = codingDemoHostSandbox(verification, process.execPath,
    ['-e', `require('fs').readFileSync(${JSON.stringify(outside)}, 'utf8')`]);
  await assert.rejects(run(denied.command, denied.args, { cwd: verification }));
});

test('acceptance sandbox supports Node 22.13 and refuses to run without isolation', () => {  const flags = new Set(['--permission', '--allow-fs-read', '--allow-fs-write', '--test-isolation']);
  assert.deepEqual(codingDemoAcceptanceArgs('/tmp/verify', flags, '24.22.3'), [
    '--permission', '--allow-fs-read=/tmp/verify', '--allow-fs-write=/tmp/verify',
    '--test', '--test-isolation=none', 'test/acceptance.test.js',
  ]);
  const node22 = new Set(['--permission', '--allow-fs-read', '--allow-fs-write']);
  assert.deepEqual(codingDemoAcceptanceArgs('/tmp/verify', node22, '22.13.0'), [
    '--permission', '--allow-fs-read=/tmp/verify', '--allow-fs-write=/tmp/verify',
    '--test', '--experimental-test-isolation=none', 'test/acceptance.test.js',
  ]);
  assert.throws(() => codingDemoAcceptanceArgs('/tmp/verify',
    new Set(['--permission', '--allow-fs-read', '--allow-fs-write']), '20.0.0'), CodingDemoSandboxUnavailable);
  assert.throws(() => codingDemoAcceptanceArgs('/tmp/verify',
    new Set(['--allow-fs-read', '--allow-fs-write', '--test-isolation']), '24.22.3'), CodingDemoSandboxUnavailable);
});

test('the OpenCode v2 process receives the isolated directory, no legacy flags, and EOF on stdin',
  { skip: process.platform === 'win32' }, async t => {
  const { runCodingDemoOpenCode } = await import('../../../../apps/client/src/capabilities/execution/coding-demo-opencode');
  const { writeFile, rm } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'opencode-command-'));
  const skillDirectory = await mkdtemp(join(tmpdir(), 'opencode-skill-'));
  t.after(async () => {
    await Promise.all([rm(root, { recursive: true, force: true }), rm(skillDirectory, { recursive: true, force: true })]);
    delete process.env.CODING_DEMO_SKILL_DIR;
    delete process.env.CODING_DEMO_SKILL_OUTPUT;
  });
  const body = '# patchCodingAgent v1\n\nFixture body.';
  await writeFile(join(skillDirectory, 'SKILL.md'),
    `---\nname: patchCodingAgent\nversion: 1\ndescription: fixture\n---\n\n${body}\n`);
  const output = `<skill_content name="patchCodingAgent">\n# Skill: patchCodingAgent\n\n${body}\n\n`
    + `Base directory for this skill: ${skillDirectory}\n`
    + 'Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.\n'
    + 'Note: file list is sampled.\n\n<skill_files>\n</skill_files>\n</skill_content>';
  process.env.CODING_DEMO_SKILL_DIR = skillDirectory;
  process.env.CODING_DEMO_SKILL_OUTPUT = output;
  const binary = join(root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
  const args = process.argv.slice(2);
  if (args.includes('--pure') || args.includes('--dir') || process.env.PWD !== process.cwd()) process.exit(2);
  if (!args.includes('--standalone') || !args.includes('--session')) process.exit(4);
  if (JSON.parse(process.env.OPENCODE_PERMISSION).bash !== 'deny') process.exit(3);
  const session = args[args.indexOf('--session') + 1];
  process.stdin.resume();
  process.stdin.on('end', () => {
    if (process.env.CODING_DEMO_SKILL_DIR) {
      console.log(JSON.stringify({type:'tool_use',sessionID:session,timestamp: Date.now(),part:{
        type:'tool',tool:'skill',callID:'call-skill',messageID:'demo-message',
        state:{status:'completed',input:{id:'patchCodingAgent'},output:process.env.CODING_DEMO_SKILL_OUTPUT,
          metadata:{name:'patchCodingAgent',directory:process.env.CODING_DEMO_SKILL_DIR,truncated:false},
          time:{start:Date.now()-10,end:Date.now()}}}}));
    }
    console.log(JSON.stringify({type:'text',sessionID:session,timestamp: Date.now(),part:{type:'text',messageID:'demo-message',text:'Repaired'}}));
  });
  `, { mode: 0o700 });
  const result = await runCodingDemoOpenCode({ binary, cwd: root, prompt: 'repair', traceId: '3'.repeat(32), signal: AbortSignal.timeout(5000) });
  const spans = result.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans));
  assert.ok(spans.every(span => span.traceId === '3'.repeat(32)));
  const rootSpan = spans.find(span => !span.parentSpanId);
  assert.ok(rootSpan);
  const attributes = Object.fromEntries(rootSpan.attributes.map(attribute => [attribute.key,
    'stringValue' in attribute.value ? attribute.value.stringValue :
      'intValue' in attribute.value ? attribute.value.intValue : undefined]));
  assert.equal(attributes['skill.name'], 'patchCodingAgent');
  assert.equal(attributes['skill.version'], '1');
  assert.match(String(attributes['agent_insight.skill.content_sha256']), /^[a-f0-9]{64}$/);
});
