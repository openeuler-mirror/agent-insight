import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { messageFacts, messageLog } from '../../support/core-e2e/messages-fixture.mjs';

const observation = '/v1/projects/default/observation';
const hash = value => createHash('sha256').update(value).digest('hex');
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export async function scenario002(ctx) {
  const { page, origin, workspace, stage, request, poll, modelId } = ctx;
  const data = Buffer.from(messageLog);
  const file = join(workspace, 'messages');
  const text = data.toString().replace(/\n$/, '');
  const firstLine = text.split('\n')[0];
  const lineCount = text.split('\n').length;
  const marker = 'core-e2e-observation-' + randomUUID();
  const command = `awk 'END{print NR}' ${shellQuote(file)} && head -n 1 ${shellQuote(file)}`;
  let executedTool = false;
  assert.equal(lineCount, messageFacts.total_lines);
  await writeFile(file, data);
  ctx.setModelHandler(input => {
    if (!input.tools?.length) return { content: 'Core E2E observation' };
    const toolMessages = (input.messages ?? []).filter(message => message.role === 'tool');
    if (toolMessages.length) {
      const output = toolMessages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');
      assert.ok(output.includes(String(lineCount)) && output.includes(firstLine), 'Native tool must read the fixture');
      executedTool = true;
      return { content: `总行数：${lineCount}\n第一行：${firstLine}` };
    }
    assert.ok(JSON.stringify(input.messages).includes(marker));
    const tool = input.tools.find(item => ['bash', 'shell'].includes(item.function?.name));
    assert.ok(tool, 'OpenCode did not expose a terminal tool');
    const properties = tool.function.parameters?.properties ?? {};
    return { tool_calls: [{ id: 'core_e2e_read_messages', type: 'function', function: {
      name: tool.function.name, arguments: JSON.stringify({ command,
        ...(properties.description && { description: 'Read the first line and count all fixture lines' }),
        ...(properties.timeout && { timeout: 10_000 }), ...(properties.workdir && { workdir: workspace }) }),
    } }] };
  });

  let capture;
  await stage('client-install', async () => {
    await ctx.login();
    capture = await ctx.installOpenCode();
    const privateNode = join(capture.env.AGENT_INSIGHT_HOME, 'private-node');
    await symlink(process.execPath, privateNode);
    capture.env = { ...capture.env, AGENT_INSIGHT_NODE_BIN: privateNode };
    return { personalCapture: true, fixtureSha256: hash(data) };
  });

  let sessionId;
  await stage('native-execution', async () => {
    const { stdout, stderr, code } = await ctx.runOpenCode(['run', '--model', modelId, '--agent', 'build', '--format', 'json',
      '--title', marker, marker + ': Count the lines and read the first line of ' + file], { env: capture.env });
    await ctx.evidence('native-events', { stdout, stderr, code });
    assert.equal(code, 0, stderr.slice(-1200));
    const events = stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    assert.ok(executedTool, 'Fixture never received the actual output of the OpenCode tool');
    sessionId = events.find(event => event.type === 'text')?.sessionID ?? events.find(event => event.sessionID)?.sessionID;
    assert.ok(sessionId, 'OpenCode did not return a native session ID');
    assert.ok(events.filter(event => event.type === 'text').map(event => event.part?.text).join('').includes(firstLine));
    assert.equal(hash(await readFile(file)), hash(data));
    return { sessionId, lineCount };
  });

  let trace;
  await stage('trace', async () => {
    const returned = await poll(() => request(observation + '/observation-data?' +
      new URLSearchParams({ query: marker, scope: 'all', limit: '20' })),
    result => result.items?.some(item => item.traceStatus === 'success' && item.input?.includes(marker)),
    { timeoutMs: 50_000 });
    assert.equal(returned.items.length, 1);
    trace = returned.items[0];
    assert.equal(trace.traceUser, ctx.username, 'The personal capture key must attribute the Trace to its account');
    const detail = await request(observation + '/traces/' + trace.traceId);
    const all = JSON.stringify(detail);
    assert.ok(all.includes(sessionId), 'Trace is missing the actual native session id');
    assert.ok(all.includes(firstLine) && all.includes(marker), 'Trace must include actual tool output and request input');
    assert.ok(detail.spans.some(span => /bash|shell/.test(span.name) && JSON.stringify(span).includes(firstLine)),
      'Trace lacks the actual terminal tool Span');
    const log = await readFile(join(capture.env.AGENT_INSIGHT_HOME, 'logs', 'opencode_plugin.log'), 'utf8');
    const privateRuntime = log.split('\n').some(line =>
      line.includes('kickUploader.spawned') && line.includes('runtime=' + capture.env.AGENT_INSIGHT_NODE_BIN));
    assert.ok(privateRuntime, 'The uploader must start with the configured private Node executable');
    return { traceId: trace.traceId, sessionId, traceUser: trace.traceUser, privateRuntime };
  });

  await stage('continued-session', async () => {
    const followup = marker + ' follow-up';
    const reply = 'This is the second answer in the same conversation.';
    const tracePath = observation + '/traces/' + trace.traceId;
    const before = await poll(() => request(tracePath), result => result.status === 'success', { timeoutMs: 15_000 });
    const firstRoot = before.spans.find(span => span.spanId === before.rootSpanId);
    assert.ok(firstRoot?.endTimeUnixNano);
    const pause = Promise.withResolvers();
    ctx.setModelHandler(input => {
      if (JSON.stringify(input.messages?.at(-1) ?? {}).includes(followup)) return pause.promise.then(() => ({ content: reply }));
      return { content: 'Core E2E continued session' };
    });
    const run = ctx.runOpenCode(['run', '--session', sessionId, '--model', modelId, '--agent', 'build', '--format', 'json',
      followup], { env: capture.env });
    let running;
    try {
      const find = () => request(observation + '/observation-data?' + new URLSearchParams({ query: marker, scope: 'all', limit: '20' }));
      running = await poll(find, result => result.items?.some(item => item.traceId === trace.traceId && item.traceStatus === 'running'),
        { timeoutMs: 15_000 });
      assert.equal(running.items.length, 1);
      const active = await request(tracePath);
      assert.equal(active.rootSpanId, before.rootSpanId);
      assert.ok(active.spans.some(span => span.name === 'execution.started' && typeof span.attributes.input === 'string' && span.attributes.input.includes(followup)));
    } finally {
      pause.resolve();
      const result = await run;
      assert.equal(result.code, 0, result.stderr.slice(-1200));
    }
    const finished = await poll(() => request(tracePath), result => result.status === 'success' &&
      result.spans.some(span => span.attributes.output === reply), { timeoutMs: 15_000 });
    const root = finished.spans.find(span => span.spanId === finished.rootSpanId);
    const second = finished.spans.find(span => span.name === 'execution.started' && typeof span.attributes.input === 'string' && span.attributes.input.includes(followup));
    assert.ok(root?.endTimeUnixNano && second);
    assert.equal(finished.rootSpanId, before.rootSpanId);
    const spanIds = new Set(finished.spans.map(span => span.spanId));
    assert.ok(finished.spans.every(span => !span.parentSpanId || spanIds.has(span.parentSpanId)),
      'Every Span in both turns must link to a parent in the session Trace');
    const completions = finished.spans.filter(span => span.name === 'execution.finished');
    assert.equal(completions.length, 2);
    assert.ok(completions.every(span => span.startTimeUnixNano === span.endTimeUnixNano),
      'Completion markers belong at the end of each turn');
    const elapsed = (BigInt(root.endTimeUnixNano) - BigInt(root.startTimeUnixNano)) / 1_000_000n;
    const idle = (BigInt(second.startTimeUnixNano) - BigInt(firstRoot.endTimeUnixNano)) / 1_000_000n;
    assert.ok(idle > 0n && Number.isFinite(finished.latencyMs));
    assert.equal(finished.latencyMs, Number(elapsed - idle));
    return { traceId: trace.traceId, sessionId, firstStatus: running.items[0].traceStatus, finalStatus: finished.status,
      userTurns: finished.spans.filter(span => span.name === 'execution.started').length, elapsedMs: Number(elapsed),
      latencyMs: finished.latencyMs, betweenTurnsMs: Number(idle) };
  });

  const traceRow = page.getByRole('row', { name: `查看 Trace ${trace.executionId} 详情`, exact: true });
  await stage('trace-ui', async () => {
    await page.goto(origin + '/trace?' + new URLSearchParams({ query: marker }));
    await traceRow.getByRole('link', { name: `诊断 Trace ${trace.executionId}`, exact: true }).waitFor();
    await traceRow.click();
    await page.waitForURL(url => url.pathname === '/trace/' + trace.traceId);
    await page.getByRole('treeitem').first().waitFor();
    await page.reload();
    await page.getByRole('treeitem').first().waitFor();
    return { traceId: trace.traceId, persistedAfterReload: true };
  });

  await stage('agent-ui', async () => {
    await page.goto(origin + '/agents');
    const entry = page.locator('a[href^="/trace?"]').filter({ hasText: /链路追踪|Trace/i }).first();
    await entry.click();
    await page.waitForURL(url => url.pathname === '/trace' && url.searchParams.has('agentName'));
    await traceRow.waitFor();
    return { traceId: trace.traceId, foundThroughAgentOverview: true };
  });
}
