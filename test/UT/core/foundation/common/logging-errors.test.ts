import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApplicationError, createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { loggingConfig } from '../../../../../packages/core/foundation/common/logging/config';
import { createLogger } from '../../../../../packages/core/foundation/common/logging/runtime';

function logFiles(directory: string) {
  return readdirSync(directory).filter((name) => name.endsWith('.ndjson')).map((name) => join(directory, name));
}

function readLogs(directory: string) {
  return logFiles(directory).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
}

const fields = { requestId: 'request-1', instanceId: 'platform-a', module: 'observation' };

test('LOG_LEVEL ignores case and surrounding whitespace while rejecting unknown levels', (t) => {
  const previous = process.env.LOG_LEVEL;
  t.after(() => {
    if (previous === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = previous;
  });

  delete process.env.LOG_LEVEL;
  assert.equal(loggingConfig().minLevel, 'warn');
  for (const [input, expected] of [['INFO', 'info'], [' Debug ', 'debug'], ['warn\t', 'warn'], ['error', 'error']]) {
    process.env.LOG_LEVEL = input;
    assert.equal(loggingConfig().minLevel, expected);
  }
  for (const input of ['', '   ', 'TRACE']) {
    process.env.LOG_LEVEL = input;
    assert.throws(loggingConfig, /Invalid LOG_LEVEL/);
  }
});

test('an error response shares its identifiers with one redacted diagnostic record', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-insight-errors-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const logger = createLogger({ minLevel: 'warn', destination: { kind: 'file', directory, maxFileBytes: 4096, maxTotalBytes: 8192, retentionDays: 2 } });
  const reporter = createErrorReporter(logger);
  const cause = Object.assign(new Error('Authorization: Bearer private-token; private-trace-body\n    at /pretend/secret-frame.ts:1:1'), { code: '23505' });
  const error = new ApplicationError({ code: 'TRACE_IMPORT_CONFLICT', category: 'conflict', safeMessage: '导入已存在', retryable: false }, { cause });

  logger.log('info', 'below production level', fields);
  const { category, response } = reporter.capture(error, fields);
  assert.deepEqual(response, {
    code: 'TRACE_IMPORT_CONFLICT', error_id: response.error_id, request_id: fields.requestId, message: '导入已存在', retryable: false,
  });
  assert.ok(response.error_id);
  assert.equal(httpStatusForError(category), 409);

  const logs = readLogs(directory);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].error_id, response.error_id);
  assert.equal(logs[0].request_id, response.request_id);
  assert.equal(logs[0].instance_id, fields.instanceId);
  assert.equal(logs[0].details.cause.code, '23505');
  assert.ok(logs[0].details.cause.stack.length > 0);
  assert.doesNotMatch(JSON.stringify(logs[0]), /private-token|private-trace-body|secret-frame/);

  const unknown = reporter.capture(new Error('server password: must-never-leave'), fields);
  assert.equal(httpStatusForError(unknown.category), 500);
  assert.equal(unknown.response.code, 'INTERNAL_ERROR');
  assert.notEqual(unknown.response.error_id, response.error_id);
  assert.doesNotMatch(JSON.stringify([unknown.response, ...readLogs(directory)]), /must-never-leave/);
});

test('log file limits hold across writes and logger restarts', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-insight-rotation-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const unrelated = join(directory, 'system.log');
  writeFileSync(unrelated, 'leave other service logs alone');
  const policy = { minLevel: 'warn', destination: { kind: 'file', directory, maxFileBytes: 1024, maxTotalBytes: 2200, retentionDays: 2 } } as const;
  const first = createLogger(policy);
  first.log('warn', 'prior process', fields);
  const [expired] = logFiles(directory);
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  utimesSync(expired, old, old);

  const resumed = createLogger(policy);
  assert.ok(!logFiles(directory).includes(expired));
  for (let i = 0; i < 32; i += 1) {
    resumed.log('warn', 'storage retry '.repeat(30), { ...fields, requestId: `request-${i}` }, {
      operation: 'observation.index', attempt: i, authorization: 'secret-header', body: { content: 'body-contents' },
    });
  }

  const lengths = logFiles(directory).map((file) => statSync(file).size);
  assert.ok(lengths.length > 1);
  assert.ok(lengths.every((bytes) => bytes <= 1024));
  assert.ok(lengths.reduce((total, bytes) => total + bytes, 0) <= 2200);
  const logs = readLogs(directory);
  assert.ok(logs.some((line) => line.request_id === 'request-31' && line.details.operation === 'observation.index'));
  assert.ok(!logs.some((line) => line.request_id === 'request-0'));
  assert.doesNotMatch(JSON.stringify(logs), /secret-header|body-contents/);
  assert.equal(readFileSync(unrelated, 'utf8'), 'leave other service logs alone');
});

test('safe model performance counters survive redaction while model and tool bodies remain private',async()=>{
 const {createLogRedactor}=await import('../../../../../packages/core/foundation/common/logging/safe-log-details');
 assert.deepEqual(createLogRedactor().redact({operation:'agent.model.complete',durationMs:42,count:3,inputTokens:200,outputTokens:10,toolCount:4,requestBytes:1000,
  prompt:'private',response:'private',arguments:'private',apiKey:'private'}),
  {operation:'agent.model.complete',durationMs:42,count:3,inputTokens:200,outputTokens:10,toolCount:4,requestBytes:1000});
});
