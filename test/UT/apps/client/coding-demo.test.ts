import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCodingDemoHandler } from '../../../../apps/client/src/handlers/coding-demo';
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
  const result = await handler.execute(command) as { outcome: string; acceptance?: { failedCount: number; symptomIds: string[] } };
  assert.equal(result.outcome, 'processed');
  assert.equal(result.acceptance?.failedCount, 4);
  assert.equal(result.acceptance?.symptomIds.length, 4);
  const invalid = await handler.execute({ ...command, input: { ...command.input, files: { ...files, '../outside': 'invalid' } } }) as { outcome: string };
  assert.equal(invalid.outcome, 'failed');
});

test('the OpenCode process receives the isolated directory and EOF on stdin', { skip: process.platform === 'win32' }, async () => {
  const { runCodingDemoOpenCode } = await import('../../../../apps/client/src/capabilities/coding-demo-opencode');
  const { writeFile } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'opencode-command-'));
  const binary = join(root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
  const args = process.argv.slice(2);
  if (args[args.indexOf('--dir') + 1] !== process.cwd() || process.env.PWD !== process.cwd()) process.exit(2);
  process.stdin.resume();
  process.stdin.on('end', () => {
    console.log(JSON.stringify({type:'text',sessionID:'demo-session',timestamp: Date.now(),part:{type:'text',messageID:'demo-message',text:'Repaired'}}));
  });
  `, { mode: 0o700 });
  const result = await runCodingDemoOpenCode({ binary, cwd: root, prompt: 'repair', traceId: '3'.repeat(32), signal: AbortSignal.timeout(5000) });
  const spans = result.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans));
  assert.ok(spans.every(span => span.traceId === '3'.repeat(32)));
  assert.equal(spans.filter(span => !span.parentSpanId).length, 1);
});
