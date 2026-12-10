import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installQoderCollector } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_setup.mjs';
import { buildQoderOtlpPayload, resolveQoderLocalTokenDatabase } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_trace_collector.mjs';
import { resolveTraceEndpoint, uploadPending } from '../../../../../extensions/observation/agent-runtimes/qoder/qoder_uploader_client.mjs';

test('Qoder Desktop global and CN use the corresponding hook and token directories', t => {
  const root = mkdtempSync(join(tmpdir(), 'qoder-desktop-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [distribution, dotdir, app] of [['global', '.qoder', 'Qoder'], ['cn', '.qoder-cn', 'QoderCN']]) {
    const homeDir = join(root, distribution);
    const insightDir = join(homeDir, 'insight');
    const result = installQoderCollector({ homeDir, insightDir, product: 'desktop', distribution,
      host: 'http://127.0.0.1:4319', apiKey: 'dummy-key', startUploader: false, configureTokenUsageEnvironment: false });
    assert.equal(result.settingsPath, join(homeDir, dotdir, 'settings.json'));
    const settings = JSON.parse(readFileSync(result.settingsPath, 'utf8'));
    assert.ok(settings.hooks.Stop[0].hooks[0].command.includes('qoder_trace_collector.mjs'));
    const db = resolveQoderLocalTokenDatabase('desktop', { homeDir, platform: 'darwin', qoderHome: join(homeDir, dotdir) });
    assert.equal(db, join(homeDir, 'Library', 'Application Support', app, 'SharedClientCache', 'cache', 'db', 'local.db'));
  }
});

test('Qoder preserves a scoped Trace URL and migrates the legacy URL and platform host', () => {
  const endpoint = 'https://example.invalid/v1/projects/qoder-test/observation/otlp/v1/traces';
  assert.equal(resolveTraceEndpoint(endpoint), endpoint);
  const host = 'http://127.0.0.1:4319';
  const migrated = host + '/v1/projects/default/observation/otlp/v1/traces';
  assert.equal(resolveTraceEndpoint(host + '/'), migrated);
  assert.equal(resolveTraceEndpoint(host + '/api/ingest/otel/v1/traces/'), migrated);
});

test('Qoder sends the existing pending file with Bearer when its installed configuration uses the legacy route', async t => {
  const insightDir = mkdtempSync(join(tmpdir(), 'qoder-legacy-upload-'));
  t.after(() => rmSync(insightDir, { recursive: true, force: true }));
  const spoolDir = join(insightDir, 'spool');
  mkdirSync(join(spoolDir, 'pending'), { recursive: true });
  const pending = { resourceSpans: [{ scopeSpans: [] }] };
  writeFileSync(join(spoolDir, 'pending', 'stored.json'), JSON.stringify(pending));
  const route = '/v1/projects/default/observation/otlp/v1/traces';
  const legacy = '/api/ingest/otel/v1/traces';
  const sent: unknown[] = [];
  const receiver = createServer((request, response) => {
    if (request.url !== route || request.headers.authorization !== 'Bearer qoder-legacy-key' ||
      request.headers['x-witty-api-key']) {
      response.writeHead(410).end();
      return;
    }
    const body: Buffer[] = [];
    request.on('data', chunk => body.push(chunk));
    request.on('end', () => {
      sent.push(JSON.parse(Buffer.concat(body).toString('utf8')));
      response.writeHead(200).end();
    });
  });
  receiver.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(done => receiver.close(() => done())));
  await once(receiver, 'listening');
  const address = receiver.address();
  assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  assert.equal((await fetch(origin + legacy, { method: 'POST' })).status, 410);
  const configuration = [
    'AGENT_INSIGHT_HOST=' + origin + legacy,
    'AGENT_INSIGHT_API_KEY=qoder-legacy-key',
    'AGENT_INSIGHT_QODER_SPOOL_DIR=' + spoolDir,
  ].join('\n');
  const configFile = join(insightDir, 'qoder-cli.config');
  writeFileSync(configFile, configuration);
  const response = await uploadPending({
    insightDir,
    env: { AGENT_INSIGHT_QODER_PRODUCT: 'cli' },
  });
  assert.equal(response.uploaded, 1);
  assert.deepEqual(sent, [pending]);
  assert.equal(readFileSync(configFile, 'utf8'), configuration);
});

test('Qoder CLI exports bound gateway attempts and keeps ambiguous service IDs at the root', () => {
  const sessionId = 'qoder-inference-test';
  const at = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000).toISOString();
  const [matched, failed] = [1, 2].map(index => `00000000-0000-4000-8000-00000000000${index}`);
  const common = { session_id: sessionId, agent: 'qoder', state: 'completed' };
  const input = {
    hookEvents: [{ capturedAt: at(0), event: { hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: 'ping' } },
      { capturedAt: at(5), event: { hook_event_name: 'Stop', session_id: sessionId } }],
    transcriptRecords: [{ type: 'user', sessionId, timestamp: at(0), message: { content: 'ping' } },
      { type: 'assistant', sessionId, timestamp: at(4), message: { id: 'response-1', content: [{ type: 'text', text: 'pong' }] } }],
    inferenceCalls: [
      { ...common, call_id: matched, response_id: 'response-1', started_at: at(1), completed_at: at(4), status_code: 200, upstream_request_id: 'model-ok' },
      { ...common, call_id: failed, started_at: at(2), completed_at: at(3), status_code: 503, upstream_request_id: 'model-error' },
    ],
  };
  const getSpans = (product: string, capturedPromptAt = at(0), userContent: string | { type: string; text: string }[] = 'ping') =>
    buildQoderOtlpPayload({
      ...input,
      product,
      hookEvents: [{ ...input.hookEvents[0], capturedAt: capturedPromptAt }, input.hookEvents[1]],
      transcriptRecords: [{ ...input.transcriptRecords[0], message: { content: userContent } }, input.transcriptRecords[1]],
    }).resourceSpans[0].scopeSpans[0].spans;
  const get = (span: ReturnType<typeof getSpans>[number] | undefined, name: string) => JSON.parse(String(
    span?.attributes.find(attr => attr.key === 'agent_insight.inference.' + name)?.value.stringValue ?? '[]',
  ));
  const spans = getSpans('cli');
  const llm = spans.find(span => span.attributes.some(attr => attr.key === 'qoder.llm.message_id' && attr.value.stringValue === 'response-1'));
  assert.deepEqual(get(llm, 'call_ids'), [matched]);
  assert.deepEqual(get(llm, 'attempts').map((item: any) => [item.call_id, item.status_code, item.upstream_request_id]), [[matched, 200, 'model-ok']]);
  const root = spans.find(span => !span.parentSpanId);
  assert.deepEqual(get(root, 'unassigned_calls').map((item: any) => [item.call_id, item.status_code, item.upstream_request_id]), [[failed, 503, 'model-error']]);
  assert.ok(getSpans('desktop').every(span => !span.attributes.some(attr => attr.key.startsWith('agent_insight.inference.'))));

  const delayedHookSpans = getSpans('cli', at(4.5), [{ type: 'text', text: 'ping' }]);
  const delayedHookLlm = delayedHookSpans.find(span => span.attributes.some(attr => attr.key === 'qoder.llm.message_id' && attr.value.stringValue === 'response-1'));
  assert.deepEqual(get(delayedHookLlm, 'attempts'), get(llm, 'attempts'));
  assert.equal(delayedHookSpans.find(span => !span.parentSpanId)?.startTimeUnixNano, root?.startTimeUnixNano);
});
