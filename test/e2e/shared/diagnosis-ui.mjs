import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {poll,writePrivate} from './runtime.mjs';
import {assertSameTraceSnapshot} from './skill-evidence.mjs';

export function waitForDiagnosis(ctx, route, evidenceFile, complete) {
 return poll(async () => {
  try {
   const result = await ctx.api(route);
   writePrivate(path.join(ctx.root, 'private', evidenceFile), result);
   return result;
  } catch (error) {
   if (error.status !== 409) throw error;
   return null;
  }
 }, result => result && complete(result), 480000, 2000);
}

export async function diagnoseTrace(ctx, page, trace, shot) {
  const {baseUrl, api, root} = ctx;
  await page.goto(baseUrl + '/trace?' + new URLSearchParams({taskId: trace.taskId}));
  await page.getByRole('link', {name: '故障诊断', exact: true}).click();
  await page.waitForURL(url => url.pathname === '/agent-debug' && url.searchParams.get('executionId') === trace.executionId);
  await page.getByRole('button', {name: '开启分析', exact: true}).click();
  const accepted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent-debug/runs' && response.request().method() === 'POST');
  accepted.catch(() => {});
  await page.getByRole('dialog', {name: '确认开启分析？'}).getByRole('button', {name: '确认开启分析', exact: true}).click();
  const response = await accepted;
  assert.equal(response.status(), 202);
  const run = await response.json();
  assert.equal(run.executionId, trace.executionId);
  assert.match(run.sourceHash, /^[a-f0-9]{64}$/);
  writePrivate(path.join(root, 'private/diagnosis-accepted.json'), run);

  const endpoint = '/api/agent-debug/runs?' + new URLSearchParams({runId: run.runId});
  const diagnosis = await waitForDiagnosis(ctx, endpoint, 'diagnosis.json', value => {
    if (['failed', 'stopped'].includes(value.status)) throw new Error(`Diagnosis ${value.status}: ${value.error || ''}`);
    return value.status === 'done';
  });
  assert.equal(diagnosis.executionId, run.executionId);
  assert.equal(diagnosis.sourceHash, run.sourceHash);
  const [validation, trajectory, output, current] = await Promise.all([
    api(endpoint + '&artifact=validation'),
    api(endpoint + '&artifact=trajectory'),
    api(endpoint + '&artifact=output'),
    api('/api/observe/session?' + new URLSearchParams({taskId: trace.taskId})),
  ]);
  assert.equal(validation.passed, true);
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'private/baseline-trace.json'), 'utf8'));
  assertSameTraceSnapshot(baseline.interactions, current.interactions);
  assert.ok(trajectory.events.some(event => event.meta?.source_refs?.some(ref => ref.executionId === trace.executionId)));
  const eventIds = new Set(trajectory.events.map(event => event.event_id));
  const findings = output.flatMap(group => {
    assert.ok(eventIds.has(group.event_id));
    return group.fm_list;
  });
  for (const item of findings) {
    for (const ref of item.evidence) assert.ok(eventIds.has(ref.event_id));
  }

  await page.getByRole('tab', {name: '根因报告', exact: true}).click();
  const report = page.getByRole('region', {name: '根因诊断报告', exact: true});
  await report.waitFor();
  let verifiedJumps = 0;
  if (findings.length) {
    await report.getByRole('button', {name: /^步骤 [0-9]+$/}).first().click();
    await page.getByRole('tabpanel', {name: '轨迹画像', exact: true}).waitFor();
    verifiedJumps = 1;
  }
  await shot('diagnosis');
  return {reportId: diagnosis.runId, executionId: run.executionId, sourceHash: run.sourceHash, issueCount: findings.length, verifiedJumps};
}
