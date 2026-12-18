import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createCollectorReplay } from '../../../support/observation-collector';

const root = resolve('test/UT/extensions/observation');
type CollectorSuite = {
  framework: string;
  directory: string;
  pattern: string;
  modulePath?: string;
  protobuf?: boolean;
  trace?: {
    framework: string;
    modelSpan?: string;
    inputTokens?: string;
    output?: string;
    tokens?: number;
    failedTool?: string;
    child?: string;
    childTool?: string;
  };
};
const llamaIndexPath = resolve('extensions/observation/agent-runtimes/llamaindex');
const suites: CollectorSuite[] = [
  { framework: 'Hermes', directory: root, pattern: 'test_hermes_distribution.py',
    trace: { framework: 'hermes', modelSpan: 'llm.fixture', output: 'Shipped.' } },
  { framework: 'JiuwenSwarm', directory: root, pattern: 'test_jiuwen_distribution.py', trace: { framework: 'jiuwen' } },
  { framework: 'LlamaIndex', directory: root, pattern: 'test_llamaindex_distribution.py',
    modulePath: llamaIndexPath,
    trace: { framework: 'llamaindex', modelSpan: 'Chat', inputTokens: '12', failedTool: 'lookup' } },
  { framework: 'QwenPaw', directory: resolve(root, 'qwenpaw'), pattern: 'installer_test.py',
    trace: { framework: 'qwenpaw', modelSpan: 'llm.fixture-model', inputTokens: '12', output: 'The order shipped', failedTool: 'lookup_order' } },
  { framework: 'xiaoO', directory: resolve(root, 'xiaoo'), pattern: '*_test.py',
    trace: { framework: 'xiaoo', modelSpan: 'chat fixture', inputTokens: '12', child: 'Verifier', childTool: 'file_read' } },
];
const canRun = process.platform !== 'win32' &&
  spawnSync('python3', ['-I', '-c', 'import sys; raise SystemExit(sys.version_info < (3, 11))']).status === 0;
function hasSdk(...modules: string[]) {
  return canRun && spawnSync('python3', ['-I', '-c',
    'from importlib.util import find_spec; import sys; raise SystemExit(not all(find_spec(name) for name in sys.argv[1:]))',
    ...modules], { timeout: 5000 }).status === 0;
}

if (hasSdk('llama_index.core', 'llama_index.observability.otel')) {
  suites.push({ framework: 'LlamaIndex streaming', directory: root, pattern: 'test_llamaindex_streaming.py',
    modulePath: llamaIndexPath, trace: { framework: 'llamaindex', tokens: 15 } });
}
if (hasSdk('autogen_agentchat', 'autogen_ext', 'opentelemetry.sdk')) {
  suites.push({ framework: 'AutoGen', directory: resolve(root, 'autogen'), pattern: 'collector_test.py',
    modulePath: resolve('extensions/observation/agent-runtimes/autogen'), protobuf: true,
    trace: { framework: 'autogen', tokens: 27 } });
}

for (const { framework, directory, pattern, modulePath, protobuf, trace } of suites) {
  test(framework + ' Python collector regression suite', {
    skip: canRun ? false : 'The collector tests require Bash and Python 3.11 or later.',
    timeout: 30_000,
  }, async t => {
    const scratch = mkdtempSync(join(tmpdir(), 'python-collector-fixture-'));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const fixture = join(scratch, 'otlp.json');
    const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', directory, '-p', pattern], {
      encoding: 'utf8',
      timeout: 25_000,
      env: { ...process.env, COLLECTOR_TEST_OTLP_OUTPUT: fixture, ...(modulePath && { PYTHONPATH: modulePath }) },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /Ran [1-9][0-9]* tests?/);
    if (!trace) return;

    const packets: unknown[] = JSON.parse(readFileSync(fixture, 'utf8'));
    const replay = createCollectorReplay();
    for (const packet of [...packets, ...packets]) {
      if (protobuf) {
        assert.ok(typeof packet === 'string');
        await replay.ingest('traces', Buffer.from(packet, 'base64'), { media: 'protobuf', compression: 'identity', maxBytes: 1024 * 1024 });
      } else await replay.ingest('traces', packet);
    }
    const traces = await replay.read();
    const observed = trace.modelSpan ? traces.find(({ detail }) => detail.spans.some(span => span.name === trace.modelSpan)) : traces[0];
    assert.ok(observed, trace.modelSpan);
    const { detail, executions: [main, ...agents] } = observed;
    assert.equal(main.framework, trace.framework);
    if (trace.tokens !== undefined) assert.equal(main.tokens, trace.tokens);
    if (protobuf) {
      assert.deepEqual(agents.map(agent => agent.agentName).sort(), ['researcher', 'reviewer']);
      assert.equal(main.toolCallCount, 1);
      assert.equal(main.llmCalls, 2);
      assert.match(main.output ?? '', /Verified shipment/);
      return;
    }
    if (trace.framework === 'jiuwen') {
      assert.equal(traces.length, 1);
      assert.equal(agents.length, 0);
      assert.equal(main.latencyMs, 5000);
      assert.equal(main.llmCalls, 2);
      assert.equal(main.input, '0');
      assert.equal(main.output, '65000');
      const prompts = detail.spans.filter(s => s.parentSpanId === detail.rootSpanId);
      assert.deepEqual(prompts.map(s => s.attributes.input).sort(), ['0', '63000']);
      assert.ok(prompts.every(s => s.name === 'native' && s.attributes.role === 'user' && s.attributes['openjiuwen.trace.root'] === true));
      return;
    }
    const followup = ['qwenpaw', 'hermes'].includes(trace.framework);
    assert.equal(main.llmCalls, followup || trace.framework === 'xiaoo' ? 2 : 1);
    if (followup) {
      assert.equal(traces.length, 1);
      assert.equal(agents.length, 0);
      assert.equal(detail.spans.filter(span => !span.parentSpanId).length, 1);
      assert.equal(main.output, 'Confirmed.');
      assert.equal(detail.spans.filter(span => span.attributes['agent_insight.session_turn']).length, 2);
    }
    if (!trace.modelSpan) {
      assert.equal(main.model, 'test');
      return;
    }
    const model = detail.spans.find(span => span.name === trace.modelSpan)!;
    assert.equal(model.attributes['gen_ai.operation.name'], 'chat');
    assert.ok(detail.spans.some(span => span.spanId === model.parentSpanId));
    if (trace.inputTokens) assert.equal(model.attributes['gen_ai.usage.input_tokens'], trace.inputTokens);
    if (trace.output) assert.equal(model.attributes.output, trace.output);
    if (trace.failedTool) {
      assert.equal(main.toolCallErrorCount, 1);
      assert.ok(main.toolCalls?.some(tool => tool.name === trace.failedTool && tool.failed));
    }
    if (trace.child) {
      const child = detail.spans.find(span => span.name === trace.child);
      const tool = detail.spans.find(span => span.name === trace.childTool);
      assert.ok(child && tool);
      assert.equal(tool.parentSpanId, child.spanId);
      assert.equal(main.tokens, 34);
      assert.equal(main.latencyMs, 0.0003);
      assert.equal(traces.length, 1);
    }
  });
}
