import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {poll, writePrivate} from './runtime.mjs';

async function reviewDraft(ctx, page, {run, name, version}) {
  const {api, root} = ctx;
  const runEndpoint = '/api/agent-debug/runs?runId=' + encodeURIComponent(run.runId);
  const completed = await poll(async () => {
    const value = await api(runEndpoint);writePrivate(path.join(root, 'private/diagnosis-contract-run.json'), value);
    if (['failed', 'stopped'].includes(value.status)) throw Error(`Diagnosis ${value.status}: ${value.error || ''}`);
    return value;
  }, value => value.status === 'done', 480000, 1500);
  const output = await api(runEndpoint + '&artifact=output');assert.equal(output.flatMap(group => group.fm_list).length, 1);
  await page.waitForURL(url => url.pathname === '/agent-debug');
  await page.getByRole('tab', {name: '根因报告', exact: true}).click();
  const snapshotUrl = `**/api/skills/by-name/${name}/diagnosis-inputs?version=${version}`;
  const failSnapshot = route => route.fulfill({status: 503, json: {error: 'E2E snapshot temporarily unavailable'}});
  await page.route(snapshotUrl, failSnapshot);
  await page.reload();await page.getByRole('tab', {name: '根因报告', exact: true}).click();
  await page.getByRole('button', {name: '重新读取', exact: true}).waitFor();
  assert.equal(await page.getByRole('button', {name: '生成优化计划', exact: true}).isEnabled(), false);
  await page.unroute(snapshotUrl, failSnapshot);await page.getByRole('button', {name: '重新读取', exact: true}).click();
  await page.getByText(/查看执行快照/).waitFor();
  await page.getByRole('button', {name: /请选择诊断发现/}).click();await page.getByRole('button', {name: '全选', exact: true}).click();await page.keyboard.press('Escape');
  await page.getByRole('textbox', {name: /修改范围与保留约束/}).fill('只追加完整分页和三行核验要求，保留脚本逐字不变。');
  let posts = 0;
  const countPost = request => {if (new URL(request.url()).pathname === `/api/skills/by-name/${name}/diagnosis-inputs` && request.method() === 'POST') posts++;};
  page.on('request', countPost);
  const imported = page.waitForResponse(response => new URL(response.url()).pathname === `/api/skills/by-name/${name}/diagnosis-inputs` && response.request().method() === 'POST');
  imported.catch(() => {});await page.getByRole('button', {name: '生成优化计划', exact: true}).dblclick();
  page.off('request', countPost);assert.equal(posts, 1);
  const planResponse = await imported;assert.ok(planResponse.ok());const plan = await planResponse.json();
  assert.equal(planResponse.request().postDataJSON().runId, run.runId);
  assert.equal(planResponse.request().postDataJSON().baseVersion, version);
  await page.waitForURL(url => url.pathname === '/skills' && url.searchParams.get('sessionId') === plan.sessionId);
  await page.getByRole('button', {name: '确认计划并生成候选', exact: true}).waitFor();
  await page.reload();await page.getByRole('button', {name: '确认计划并生成候选', exact: true}).waitFor();
  await page.screenshot({path: path.join(root, 'diagnosis-trace-plan.png'), fullPage: true});
  return {runId: completed.runId, sessionId: plan.sessionId, findingCount: 1, snapshotRetry: true, duplicatePosts: posts, fixedBaseline: version, reloaded: true};
}

export async function verifyDiagnosisStop(ctx, page) {
  const id = randomUUID(), now = new Date().toISOString();
  const imported = await ctx.api('/api/observe/traces/import', {method: 'POST', body: JSON.stringify({fileName: 'diagnosis-stop.json', bundle: {
    format: 'agent-insight.trace-bundle', version: 1, exportedAt: now, rootExecutionId: id,
    executions: [{execution: {id, taskId: id, query: 'DIAGNOSIS-STOP-FIXTURE', framework: 'opencode', timestamp: now, skills: [], invokedSkills: [], observedAgents: [], isSubagent: false}, session: {taskId: id, startTime: now, interactions: [{role: 'user', content: 'DIAGNOSIS-STOP-FIXTURE'}, {role: 'assistant', content: 'Waiting for cancellation.'}]}}],
  }})});
  const executionId = imported.rootExecutionId;
  assert.ok(executionId);
  await page.goto(ctx.baseUrl + '/agent-debug?executionId=' + encodeURIComponent(executionId));
  await page.getByRole('button', {name: '开启分析', exact: true}).click();
  const accepted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent-debug/runs' && response.request().method() === 'POST');accepted.catch(() => {});
  await page.getByRole('dialog', {name: '确认开启分析？', exact: true}).getByRole('button', {name: '确认开启分析', exact: true}).click();
  const response = await accepted;assert.equal(response.status(), 202);const run = await response.json();
  const endpoint = '/api/agent-debug/runs?runId=' + encodeURIComponent(run.runId);
  try {
  await poll(async () => {
    const value = await ctx.api(endpoint + '&activity=1');writePrivate(path.join(ctx.root, 'private/diagnosis-stop-activity.json'), value);return value;
  }, value => value.some(item => typeof item.message === 'string' && /正在执行 · (bash|shell|Execute controlled E2E fixture operation)$/.test(item.message)), 90000, 500);
  await page.getByRole('button', {name: '终止诊断', exact: true}).click();
  const stopped = await poll(() => ctx.api(endpoint), value => {
    if (['done', 'failed'].includes(value.status)) throw Error('Cancellation did not stop the real task');
    return value.status === 'stopped';
  }, 60000, 500);
  assert.ok(!stopped.ready.includes('output'));
  await page.getByRole('button', {name: '已终止', exact: true}).waitFor();await page.reload();
  await page.getByRole('button', {name: '已终止', exact: true}).waitFor();
  writePrivate(path.join(ctx.root, 'private/diagnosis-stop.json'), stopped);
  return {runId: run.runId, executionId, status: stopped.status, reportPublished: false, reloaded: true};
  } finally {
    const state = await ctx.api(endpoint);
    if (['queued', 'running', 'stopping'].includes(state.status)) await ctx.api(endpoint + '&action=stop', {method: 'POST'});
  }
}



export async function verifyTraceDiagnosisPlan(ctx, page) {
  const name = `e2e-export-contract-trace-${ctx.runId}`;
  const files = {'SKILL.md': `---\nname: ${name}\ndescription: Controlled trace optimization fixture.\n---\n# E2E-EXPORT-CONTRACT\nUse only the first page.\n`, 'scripts/export.py': 'import json\nprint(json.dumps({"export_rows":["row-a","row-b","row-c"]}))\n'};
  const form = new FormData();form.set('user', ctx.account.username);
  for (const [file, content] of Object.entries(files)) {form.append('files', new Blob([content]), path.basename(file));form.append('paths', `${name}/${file}`);}
  const uploaded = await fetch(ctx.baseUrl + '/api/skills/upload', {method:'POST', headers:{'x-witty-api-key':ctx.account.apiKey},body:form});
  const skill = await uploaded.json();assert.ok(uploaded.ok,skill.error);const version = skill.version.version;
  const id = randomUUID(), now = new Date().toISOString();
  const imported = await ctx.api('/api/observe/traces/import', {method:'POST',body:JSON.stringify({fileName:'diagnosis-plan.json',bundle:{format:'agent-insight.trace-bundle',version:1,exportedAt:now,rootExecutionId:id,executions:[{execution:{id,taskId:id,query:'Export all three rows.',framework:'opencode',timestamp:now,skills:[name],invokedSkills:[{name,version}],observedAgents:[],isSubagent:false},session:{taskId:id,startTime:now,interactions:[{role:'user',content:'Export all three rows.'},{role:'assistant',content:'Use only the first page.'},{role:'assistant',content:'Exported two rows.'},{role:'assistant',content:'The next batch will import the incomplete export.'}]}}]}})});
  await page.goto(ctx.baseUrl+'/agent-debug?executionId='+encodeURIComponent(imported.rootExecutionId));
  await page.getByRole('button',{name:'开启分析',exact:true}).click();
  const accepted=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/agent-debug/runs'&&response.request().method()==='POST');accepted.catch(()=>{});
  await page.getByRole('dialog',{name:'确认开启分析？',exact:true}).getByRole('button',{name:'确认开启分析',exact:true}).click();
  const response=await accepted;assert.equal(response.status(),202);const run=await response.json();
  assert.match(run.runId,/^[a-f0-9-]{36}$/i);
  return reviewDraft(ctx,page,{run,name,version});
}
