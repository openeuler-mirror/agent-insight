import {executionModel} from '../../shared/model-config.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { loginAndModel } from '../../shared/browser-setup.mjs';
import { command, poll, runtimeEnv, writePrivate } from '../../shared/runtime.mjs';
import { assertSnapshot, assertSkillAnswer, toolJsonObjects, semanticTraceHash, assertSameTraceSnapshot } from '../../shared/skill-evidence.mjs';
import { traceBaselineFiles } from './trace-only-contract.mjs';
import { verifyOptimizationReopen, reopenTraceExperiment } from './trace-only-reopen.mjs';
import { businessTraceAudit, assertFactComparison, assertNativeSkillBinding, assertTraceOnlyRequest, assertTraceOnlyResult, assertFourFieldSummary, assertLoadedSkill, decodeTraceInput, assertDatasetFreeVerification, interactionProof } from './trace-only-evidence.mjs';
import { readCoreTraceSummaries } from '../../shared/storage-evidence.mjs';
import { waitForDiagnosis } from '../../shared/diagnosis-ui.mjs';
import {verifyTraceDiagnosisPlan, verifyDiagnosisStop} from '../../shared/diagnosis-contract.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
// 内置可靠性评测集由 /api/agent-datasets 首次访问时懒创建（名字见 src/lib/agent-dataset-builtin.ts），
// 与 Trace 评测/优化流程是否新建数据集无关，比较"数据集无变化"时排除。
const BUILTIN_RELIABILITY_DATASET_NAME = '可靠性故障注入评测集（内置）';
export async function scenario004(ctx) {
  const { root, project, runId, baseUrl, stage } = ctx;
  ctx.caseId = '004';
  const browser = await chromium.launch({ channel: process.env.E2E_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1100 } });
  await context.tracing.start({ screenshots: false, snapshots: true, sources: false });
  const page = await context.newPage();page.setDefaultTimeout(45000);page.setDefaultNavigationTimeout(90000);
  const responseFor = (...args) => { const promise = page.waitForResponse(...args);promise.catch(() => {});return promise; };
  const requestFor = (...args) => { const promise = page.waitForRequest(...args);promise.catch(() => {});return promise; };
  const shot = label => page.screenshot({ path: path.join(root, `trace-only-${label}.png`), fullPage: true, animations: 'disabled', mask: [page.locator('input,textarea')] });
  const datasetRequests = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^\/api\/(agent-datasets|datasets)(\/|$)/.test(url.pathname)) datasetRequests.push({ path: url.pathname, view: url.searchParams.get('view'), method: request.method() });
  });
  const traceSnapshots={};
  let files, skill, version, env, workspace, skillDir, logFile, prompt, baseline, candidate, firstExperiment, secondExperiment, diagnosis, workSession, record, datasetSnapshot;
  const name = `e2e-messages-trace-${runId}`, marker = `E2E-${runId}-004`;
  const datasets = async () => (await ctx.api('/api/agent-datasets'))
    .filter(dataset => dataset.name !== BUILTIN_RELIABILITY_DATASET_NAME)
    .sort((a, b) => a.id.localeCompare(b.id));
  const readTrace = async reference => {
    const bundle = await ctx.api(`/api/observe/traces/export?executionId=${encodeURIComponent(reference)}`);
    const node = bundle.executions.find(node => node.execution.id === bundle.rootExecutionId);
    assert.ok(Array.isArray(node?.session?.interactions), 'Persisted Trace bundle lacks root interactions');
    return { execution: node.execution, executionId: node.execution.id, taskId: node.execution.taskId ?? node.session.taskId, query: node.execution.query ?? node.session.query, interactions: node.session.interactions };
  };
  const persistedTrace = async executionId => {
    const trace = await readTrace(executionId);
    assert.equal(trace.executionId, executionId);
    return trace;
  };
  const readTraceAudit = async () => {
    const summaries = await readCoreTraceSummaries(ctx);
    const candidates = summaries.filter(row => {
      const attributes = JSON.parse(row.attributes_json || '{}');
      return !attributes.is_subagent && (attributes.query ?? attributes.query_preview)?.includes(marker);
    });
    const traces = await Promise.all(candidates.map(async row => {
      const { taskId, query } = await readTrace(row.trace_id);
      return { taskId, query, agentName: row.agent_name };
    }));
    return businessTraceAudit(traces, prompt);
  };
  const traceAudit = () => poll(async () => {
    try { return await readTraceAudit(); }
    catch (error) { if (error.status !== 409) throw error; }
  }, Boolean, 30000, 500);
  const businessIds = async () => (await traceAudit()).businessTraceIds;
  const installFiles = snapshot => {
    for (const [file, content] of Object.entries(snapshot)) { assert.ok(!file.startsWith('/') && !file.split('/').includes('..'));const dest = path.join(skillDir, file);fs.mkdirSync(path.dirname(dest), { recursive: true });fs.writeFileSync(dest, content); }
    const actual = Object.fromEntries(Object.keys(snapshot).map(file => [file, fs.readFileSync(path.join(skillDir, file), 'utf8')]));return assertSnapshot(snapshot, actual);
  };
  try {
    await loginAndModel(ctx, page);ctx.clientKinds = ['ordinary'];await ctx.prepareClients(ctx);
    const { api } = ctx;const username = ctx.account.username;
    const sessionApi = id => `/api/skill-workbench/sessions/${id}?user=${encodeURIComponent(username)}`;
    const nativeRun = async (label, snapshot, summary) => {
      const input=path.join(root,`private/${label}-workspace-request.json`),manifest=path.join(root,`private/${label}-workspace.json`);
      writePrivate(input,{executable:path.join(root,'ordinary/bin/opencode'),clientId:ctx.clients[0].clientId,skill:{name,version,files:snapshot}});
      const prepared=await command(process.execPath,[path.join(project,'test/e2e/shared/native-skill-workspace.mjs'),input,manifest],{env,cwd:project,log:path.join(root,`private/${label}-workspace.log`),timeout:90000});assert.equal(prepared.code,0,'Native Skill workspace preparation failed; see private workspace log');
      const native=JSON.parse(fs.readFileSync(manifest));workspace=native.cwd;skillDir=path.join(workspace,'.opencode/skills',name);
      const hashes = assertSnapshot(snapshot,Object.fromEntries(Object.keys(snapshot).map(file=>[file,fs.readFileSync(path.join(skillDir,file),'utf8')]))), log = path.join(root, `private/${label}-native.log`);
      const result = await command('opencode', ['run', '--standalone', '--auto', '--agent', 'build', '--model', executionModel(), '--format', 'json', '--title', `${marker}-${label}`, prompt], { env:{...env,...native.env}, cwd: workspace, log, timeout: 300000 });
      assert.equal(result.code, 0, `${label} native task failed (timeout=${result.expired}); see private/${label}-native.log`);
      const events = fs.readFileSync(log, 'utf8').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
      const final = events.filter(e => e.type === 'text' && e.part?.text).at(-1);assert.ok(final);const taskId = final.sessionID || final.sessionId;assert.ok(taskId);
      const rows = await poll(() => api(`/api/observe/data?user=${encodeURIComponent(username)}&taskId=${taskId}&includeEvaluations=0&skipAutoEvalReady=1`), rows => rows.length === 1 && rows[0].trace_status === 'success', 120000);
      const session = await poll(() => api(`/api/observe/session?taskId=${taskId}`), value => value.interactions?.some(m => m.role === 'assistant' && String(m.content).includes('351')), 120000);
      assert.equal(session.user, username);const output = session.interactions.filter(m => m.role === 'assistant' && String(m.content).trim()).at(-1).content;
      if (summary) assertFourFieldSummary(output);else assertSkillAnswer(output, false);
      writePrivate(path.join(root, `private/${label}-trace.json`), session);
      const tools = session.interactions.flatMap(m => m.tool_calls || []);
      const binding=assertNativeSkillBinding(rows[0],tools,{name,version});
      const loaded = assertLoadedSkill(tools, path.join(skillDir, 'SKILL.md'), snapshot['SKILL.md']);
      assert.ok(tools.some(t => {const args = String(t.function?.arguments || t.arguments || '');return args.includes(logFile) && args.includes('analyze_logs.py');}), 'Actual analysis script invocation missing');
      const scriptResult=tools.filter(t=>String(t.function?.arguments||'').includes('analyze_logs.py')&&String(t.function?.arguments||'').includes(logFile)).flatMap(t=>toolJsonObjects(t.output)).find(value=>value?.root_ssh_failures===351&&value?.total_lines===2000&&value?.top_source==='150.183.249.110'&&value?.top_source_failures===80);
      assert.ok(scriptResult?.evidence?.length,'Actual script JSON evidence missing');for(const line of scriptResult.evidence)assert.ok(fs.readFileSync(logFile,'utf8').includes(line),'Script cited fabricated log evidence');
      assertFactComparison(output,scriptResult);
      assert.equal(sha(fs.readFileSync(logFile)), '6d50cefa82380651f910df35fda0995a237a3c788b7b2e3d2d37e51fb9debca9');
      for (const [file, content] of Object.entries(snapshot)) assert.equal(fs.readFileSync(path.join(skillDir, file), 'utf8'), content, 'Native Agent modified installed Skill');
      writePrivate(path.join(root, `private/${label}-trace.json`), session);
      const stored = await persistedTrace(rows[0].upload_id);
      assert.equal(decodeTraceInput(stored.query), prompt, 'Collected Trace task differs from original task');
      traceSnapshots[label]=session.interactions;
      const traceProof=interactionProof(session.interactions,stored.interactions);
      return { taskId, executionId: rows[0].upload_id, input: stored.query, output, hashes, loaded, binding, scriptResult, snapshotPublished: !summary, interactionHash: semanticTraceHash(session.interactions), diagnosticInteractionHash: traceProof.storedHash, interactionCount: session.interactions.length };
    };
    const evaluate = async (trace, label) => {
      const before = await businessIds();
      assert.ok(before.includes(trace.taskId), 'Trace audit must include the business execution being evaluated');
      await page.goto(baseUrl + '/experiments');await page.getByRole('button', { name: '新建实验', exact: true }).first().click();
      await page.getByPlaceholder('如：客服 Agent 回答质量基线', { exact: true }).fill(`e2e-no-dataset-${label}-${runId}`);
      await page.locator('select').filter({ has: page.locator('option[value="build"]') }).selectOption('build');
      await page.getByRole('button', { name: '下一步：Trace 来源 →', exact: true }).click();
      const pendingTraces = responseFor(response => {
        const url = new URL(response.url());
        return url.pathname === '/api/experiments/traces' && url.searchParams.get('search') === trace.taskId;
      }, { timeout: 120000 });
      await page.getByPlaceholder('模糊搜索 Trace ID 或任务输入…', { exact: true }).fill(trace.taskId);
      await page.getByPlaceholder('模糊搜索 Trace ID 或任务输入…', { exact: true }).press('Enter');
      const traces = await pendingTraces;
      assert.ok(traces.ok(), `Experiment Trace search returned ${traces.status()}`);
      const row = page.locator('tbody tr').filter({ has: page.getByRole('checkbox') });await poll(()=>row.count(), n=>n===1,15000,100);await row.click();
      await page.getByRole('button', { name: '下一步：预期答案 →', exact: true }).click();
      await page.getByRole('button', { name: '下一步：评估器与执行 →', exact: true }).click();
      await page.getByRole('searchbox', { name: '搜索评估器', exact: true }).fill('任务完成度（无标准答案）');
      await page.getByText('任务完成度（无标准答案）', { exact: true }).click();
      const created = responseFor(r => new URL(r.url()).pathname === '/api/experiments' && r.request().method() === 'POST');
      await page.getByRole('button', { name: '🚀 开始实验', exact: true }).click();
      const response = await created, payload = response.request().postDataJSON();writePrivate(path.join(root, `private/${label}-experiment-request.json`), payload);assertTraceOnlyRequest(payload, trace);
      const result = await response.json();assert.ok(response.ok(), result.error);assert.ok(result.id);
      const detail = await poll(async()=>{const data=await api(`/api/experiments/${result.id}?user=${encodeURIComponent(username)}`);writePrivate(path.join(root,`private/${label}-experiment.json`),data);return data;},value=>{if(['failed','partial','cancelled'].includes(value.status))throw new Error(`${label} evaluation ${value.status}`);return value.status==='done';},300000,2000);
      const checked = assertTraceOnlyResult(detail, trace);assert.deepEqual(await businessIds(), before, 'Existing Trace evaluation reran the business Agent');
      await page.getByText('任务完成度（无标准答案）', { exact: false }).first().waitFor();await shot(`${label}-evaluation`);
      return { ...checked, noBusinessRerun: true, url: new URL(page.url()).pathname, config: detail.configSnapshot, evaluatorConfigs: payload.evaluatorConfigs, evaluatorExecutionConfig: payload.evaluatorExecutionConfig };
    };
    await stage('trace-fixture', '上传两文件私有基线 B、保留完整真实日志，无目标 Skill 数据集', async () => {
      files = traceBaselineFiles(name);
      const form = new FormData();form.set('user', username);for (const [file, content] of Object.entries(files)) {form.append('files', new Blob([content]), path.basename(file));form.append('paths', `${name}/${file}`);}
      const response = await fetch(baseUrl + '/api/skills/upload', { method: 'POST', headers: { 'x-witty-api-key': ctx.account.apiKey }, body: form });const data = await response.json();assert.ok(response.ok, data.error);skill = data.skill;version = data.version.version;
      assert.equal(skill.name, name);assert.equal(skill.user, username);assert.equal(skill.visibility, 'private');
      const clientRoot = path.join(root,'ordinary');env = runtimeEnv(clientRoot, path.join(clientRoot, 'bin'));env.OPENCODE_DISABLE_MODELS_FETCH = 'true';env.AGENT_INSIGHT_HOST = baseUrl;env.AGENT_INSIGHT_API_KEY = ctx.account.apiKey;
      workspace = path.join(clientRoot, 'workspace');skillDir = path.join(workspace, '.opencode/skills', name);logFile = path.join(workspace, 'fixtures/messages');fs.mkdirSync(path.dirname(logFile),{recursive:true});fs.copyFileSync(path.join(project,'test/e2e/fixtures/messages'),logFile);
      const hashes = assertSnapshot(files,files);datasetSnapshot = await datasets();assert.ok(!datasetSnapshot.some(d => d.targetSkill === name));
      writePrivate(path.join(root,'private/baseline-files.json'),files);
      prompt = `${marker}：使用 ${name} 分析 ${logFile}。请先通过原生 skill 工具加载 ${name}，遵守其步骤。请统计 root 账户认证失败的次数，找出次数最多的来源及其次数，并给出日志证据。只分析提供的离线日志，不连接远程主机，不读取当前机器的 /var/log，不修改文件。`;
      writePrivate(path.join(root,'private/original-task.json'),{prompt,logFile,skillDir});return {skillName:name,version,skillId:skill.id,fileCount:Object.keys(files).length,hashes,datasetId:null,targetSkillDatasetCount:0};
    });
    await stage('baseline-run', '正式采集真实 OpenCode 基线任务，事实正确且保存原任务和实际加载证据', async () => {baseline = await nativeRun('baseline',files,false);return baseline;});
    await stage('skill-binding','原生 Skill 加载内容与正式上传基线一致，Trace 关联正确名称及版本',async()=>{assert.ok(baseline.loaded.nativeLoad);return {...baseline.binding,hashes:baseline.hashes};});
    await stage('trace-ui','从列表打开本轮已有 Trace，确认实际输入和结果',async()=>{
      await page.goto(baseUrl + '/trace');
      const search = page.getByRole('textbox', { name: '搜索或过滤 trace', exact: true });
      const searchResults = () => responseFor(response => {
        const url = new URL(response.url());
        return url.pathname === '/api/observe/data' && url.searchParams.get('query') === baseline.taskId
          && url.searchParams.get('listPart') === 'records';
      });
      let pending = searchResults();
      await search.fill(baseline.taskId);
      await search.press('Escape');
      let response = await pending;
      for (let retry = 0; response.status() === 409 && retry < 2; retry++) {
        pending = searchResults();
        await page.getByRole('button', { name: '重试', exact: true }).click();
        response = await pending;
      }
      assert.ok(response.ok(), `Trace search returned ${response.status()}`);
      await page.getByRole('button',{name:`Trace ID ${baseline.taskId}`,exact:true}).click();await page.waitForURL(url=>url.searchParams.get('taskId')===baseline.taskId);await page.getByRole('treeitem').first().waitFor();await shot('baseline-trace');return {taskId:baseline.taskId,executionId:baseline.executionId};
    });
    await stage('baseline-evaluation','页面新建已有 Trace 实验，无数据集、答案或上下文，唯一评估器完成度 ≥80',async()=>{firstExperiment=await evaluate(baseline,'baseline');return firstExperiment;});
    await stage('diagnosis','从原 Trace 进入故障诊断，报告通过原生校验且证据指向同一轨迹',async()=>{
      await page.goto(baseUrl+`/trace?taskId=${baseline.taskId}`);
      await page.getByRole('link',{name:'故障诊断',exact:true}).click();
      await page.waitForURL(url=>url.pathname==='/agent-debug' && url.searchParams.get('executionId')===baseline.executionId);
      const stages=page.getByRole('region',{name:'诊断阶段',exact:true});
      const stageHeader=stages.locator(':scope > header');
      const startAnalysis=stageHeader.getByRole('button',{name:'开启分析',exact:true});
      await startAnalysis.waitFor();
      const desktopViewport=page.viewportSize();
      await page.setViewportSize({width:390,height:844});
      try {
        const [titleBox,actionBox,timelineBox]=await Promise.all([
          stageHeader.getByRole('heading',{name:'诊断阶段',exact:true}).boundingBox(),
          startAnalysis.boundingBox(),
          stages.getByRole('navigation',{name:'诊断步骤',exact:true}).boundingBox(),
        ]);
        assert.ok(titleBox && actionBox && timelineBox);
        assert.ok(actionBox.x >= titleBox.x+titleBox.width);
        assert.ok(actionBox.y+actionBox.height <= timelineBox.y);
      } finally {
        await page.setViewportSize(desktopViewport);
      }
      assert.equal(await stages.getByText('待执行',{exact:true}).count(),3);
      assert.equal(await page.getByRole('tab',{name:'轨迹画像',exact:true}).getAttribute('aria-selected'),'true');
      assert.equal(await page.getByRole('group',{name:'查找执行轨迹',exact:true}).count(),0);
      assert.equal(await page.getByLabel('指定步序（可选）',{exact:true}).count(),0);
      const startDialog=page.getByRole('dialog',{name:'确认开启分析？',exact:true});
      await startAnalysis.click();
      await startDialog.getByRole('button',{name:'取消',exact:true}).click();
      await startDialog.waitFor({state:'hidden'});
      assert.equal(new URL(page.url()).searchParams.has('runId'),false);
      assert.equal(await stages.getByText('待执行',{exact:true}).count(),3);
      const accepted=responseFor(r=>new URL(r.url()).pathname==='/api/agent-debug/runs' && r.request().method()==='POST');
      await startAnalysis.click();
      await startDialog.getByRole('button',{name:'确认开启分析',exact:true}).click();
      const response=await accepted;assert.equal(response.status(),202);
      const run=await response.json();assert.equal(run.executionId,baseline.executionId);assert.deepEqual(run.anchors,[]);assert.match(run.sourceHash,/^[a-f0-9]{64}$/);
      const url=`/api/agent-debug/runs?runId=${run.runId}`;
      diagnosis=await poll(()=>api(url),data=>{if(data.status==='failed')throw new Error(data.error);return data.status==='done';},480000,2000);
      assert.ok(diagnosis.auditTraceTaskId);
      const audit = await readTrace(diagnosis.auditTraceTaskId);
      assert.equal(audit.taskId, diagnosis.auditTraceTaskId);
      assert.equal(audit.execution.agentName, 'agent-debug');
      assert.ok(audit.execution.skills?.includes('agent-debug-diagnosis'));
      assert.ok(audit.interactions.length > 0);
      const [validation,trajectory,report,scan]=await Promise.all(['validation','trajectory','output','scan'].map(key=>api(url+'&artifact='+key)));
      assert.equal(validation.passed,true);
      assert.ok(trajectory.events.length>0);
      const anchors=new Set(trajectory.events.map(event=>event.event_id));
      assert.ok(trajectory.events.some(event=>event.meta?.source_refs?.some(ref=>ref.executionId===baseline.executionId)));
      for(const group of report) {
        assert.ok(anchors.has(group.event_id));
        for(const finding of group.fm_list) for(const ref of finding.evidence) assert.ok(anchors.has(ref.event_id));
      }
      const persisted = await persistedTrace(baseline.executionId);
      assertSameTraceSnapshot(traceSnapshots.baseline, persisted.interactions);
      writePrivate(path.join(root,'private/diagnosis.json'),{run:diagnosis,validation,trajectory,report});
      const detailTabs=page.getByRole('tablist',{name:'诊断详情',exact:true});
      await page.getByRole('navigation',{name:'诊断步骤',exact:true}).getByRole('listitem').last()
        .getByText(scan.length ? '已完成' : '已跳过',{exact:true}).waitFor();
      assert.deepEqual(await detailTabs.getByRole('tab').allTextContents(),['轨迹画像','异常分析','根因报告']);
      assert.equal(await detailTabs.getByRole('tab',{name:'轨迹画像',exact:true}).getAttribute('aria-selected'),'true');
      await page.getByTitle('左侧节点 #1',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'引用此节点',exact:true}).count(),0);
      assert.equal(await page.getByLabel('报告下载',{exact:true}).count(),0);
      assert.equal(await page.getByText('Skill 步骤核验',{exact:true}).count(),0);
      await detailTabs.getByRole('tab',{name:'异常分析',exact:true}).click();
      const anomalies=page.getByRole('tabpanel',{name:'异常分析',exact:true});
      const findingCount=report.reduce((count,group)=>count+group.fm_list.length,0);
      const headline=findingCount ? `发现故障 ${findingCount} 个` : scan.length ? '未发现故障' : '未发现疑似故障';
      await anomalies.getByText(headline,{exact:true}).waitFor();
      await anomalies.getByRole('img',{name:/^5维故障分布，/}).waitFor();
      if(findingCount) await anomalies.getByRole('list',{name:'已确认故障模式',exact:true}).waitFor();
      await detailTabs.getByRole('tab',{name:'根因报告',exact:true}).click();
      const rootReport=page.getByRole('tabpanel',{name:'根因报告',exact:true}).getByRole('region',{name:'根因诊断报告',exact:true});
      await rootReport.getByRole(findingCount ? 'navigation' : 'region', {name:findingCount ? '已确认故障清单' : '核查结论',exact:true}).waitFor();
      await shot('diagnosis');
      await page.goto(baseUrl+'/trace?'+new URLSearchParams({taskId:baseline.taskId}));
      await page.getByRole('link',{name:'故障诊断',exact:true}).click();
      await page.waitForURL(url=>url.pathname==='/agent-debug' && url.searchParams.get('runId')===diagnosis.runId);
      assert.equal(await detailTabs.getByRole('tab',{name:'轨迹画像',exact:true}).getAttribute('aria-selected'),'true');
      assert.equal(await page.getByRole('group',{name:'查找执行轨迹',exact:true}).count(),0);
      const restartAnalysis=stageHeader.getByRole('button',{name:'重新分析',exact:true});
      await restartAnalysis.waitFor();
      const runsEndpoint=/\/api\/agent-debug\/runs$/;
      let rerunPosts=0;
      const rejectRerun=route=>{
        if(route.request().method()!=='POST') return route.continue();
        rerunPosts++;
        return route.fulfill({status:409,json:{error:'重新分析测试错误'}});
      };
      await page.route(runsEndpoint,rejectRerun);
      try {
        const restartDialog=page.getByRole('dialog',{name:'确认重新分析？',exact:true});
        await restartAnalysis.click();
        await restartDialog.getByRole('button',{name:'取消',exact:true}).click();
        await restartDialog.waitFor({state:'hidden'});
        assert.equal(rerunPosts,0);
        const rerunRequest=requestFor(r=>runsEndpoint.test(r.url()) && r.method()==='POST');
        await restartAnalysis.click();
        await restartDialog.getByRole('button',{name:'确认重新分析',exact:true}).click();
        const input=(await rerunRequest).postDataJSON();
        assert.equal(input.executionId,baseline.executionId);
        assert.notEqual(input.runId,diagnosis.runId);
        await stages.getByRole('alert').getByText('重新分析测试错误',{exact:true}).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('runId'),diagnosis.runId);
        assert.equal(await restartAnalysis.isEnabled(),true);
      } finally {
        await page.unroute(runsEndpoint,rejectRerun);
      }
      return {reportId:diagnosis.runId,executionId:diagnosis.executionId,sourceHash:diagnosis.sourceHash,issueCount:findingCount};
    });
    await stage('skill-verification','故障诊断保留执行时 Skill 基线、原始事件和候选处置证据',async()=>{
      const endpoint='/api/agent-debug/runs?runId='+encodeURIComponent(diagnosis.runId);
      const [input,trajectory,scan,review,validation]=await Promise.all([
        api(endpoint+'&input=1'),api(endpoint+'&artifact=trajectory'),api(endpoint+'&artifact=scan'),
        api(endpoint+'&artifact=review'),api(endpoint+'&artifact=validation'),
      ]);
      const invoked=input.skills.find(item=>item.name===name);
      assert.ok(invoked,'Diagnosis must retain the Skill recorded by the native execution');
      assert.equal(invoked.version,version);assert.match(invoked.contentHash,/^[a-f0-9]{64}$/);
      assert.equal(validation.passed,true);
      assert.ok(trajectory.events.some(event=>event.meta?.source_refs?.some(ref=>ref.executionId===baseline.executionId)));
      const reviewed=new Map(review.map(item=>[item.candidate_id??`${item.step_index}:${item.fm_id}`,item]));
      for(const item of scan){
        if(item.level==='初筛排除'){assert.ok(item.exclusion_evidence?.length);continue;}
        const final=reviewed.get(item.candidate_id??`${item.step_index}:${item.fm_id}`);
        assert.ok(final?.disposition?.status,'Every initial candidate needs a final disposition');
      }
      writePrivate(path.join(root,'private/skills-verification.json'),{input,scan,review,validation});
      return {skill:invoked.name,version:invoked.version,contentHash:invoked.contentHash,candidateCount:scan.length};
    });
    await stage('optimization','从管理中心选择本例基线，真实优化四字段摘要，记录无行为用例跳过，不创建数据集',async()=>{
      await page.goto(baseUrl+'/skills');await page.getByRole('button',{name:'新对话',exact:true}).click();await page.getByRole('button',{name:'从 Skill 管理中心选择',exact:true}).click();const picker=page.getByRole('dialog',{name:'选择 Skill',exact:true});await picker.getByPlaceholder('搜索 Skill 名称或描述').fill(name);await picker.getByPlaceholder('搜索 Skill 名称或描述').press('Enter');const card=picker.locator('article').filter({has:page.getByText(name,{exact:true})});await card.getByRole('button',{name:'选择',exact:true}).click();
      await poll(()=>page.getByRole('combobox',{name:'选择 Skill',exact:true}).inputValue(),value=>value===name,15000,100);
      const boundSessions=await api(`/api/skill-workbench/sessions?user=${encodeURIComponent(username)}`);workSession=boundSessions.sessions.find(s=>s.skillName===name);assert.ok(workSession);
      const initialized=await api(`/api/skill-workbench/sessions/${workSession.id}/optimization`,{method:'POST',body:JSON.stringify({user:username})});assert.ok(initialized.session.optSessionId);await page.reload();
      const feedback=`这是追加输出格式的单一需求。必须保留 SKILL.md 现有全部字符和章节，不修改、删除或重排任何原有内容；所有脚本逐字不变，禁止新增文件、功能、依赖或数据集。只在文件末尾追加一个 Step 3：完成原有中文分析和日志证据后，在回答末尾追加一行 E2E-SUMMARY，后接 JSON 对象，严格只含 total_lines、root_ssh_failures、top_source、top_source_failures 四字段，四个值全部直接取 Step 1 有效 JSON 的同名顶层字段，并在输出前逐项核对一致，不硬编码路径、IP 或数字。不要更改脚本输入契约。来源为 Trace ${baseline.taskId}、实验 ${firstExperiment.experimentId}、诊断 ${diagnosis.runId}。`;
      await page.getByPlaceholder('填写本轮定向诉求；留空则优化当前问题…',{exact:true}).fill(feedback);
      const request=requestFor(r=>new URL(r.url()).pathname==='/api/skill-opt/chat' && r.method()==='POST');await page.locator('[aria-label="Skill 快捷操作"]').getByRole('button',{name:'Skill 优化',exact:true}).click();const sent=(await request).postDataJSON();assert.equal(sent.mock,false);assert.equal(sent.skillName,name);assert.equal(sent.baseVersion,version);writePrivate(path.join(root,'private/optimization-request.json'),sent);
      const sessions=await api(`/api/skill-workbench/sessions?user=${encodeURIComponent(username)}`);const items=sessions.sessions||sessions;workSession=items.find(s=>s.skillName===name);assert.ok(workSession);
      const complete=await poll(async()=>{const data=await api(sessionApi(workSession.id));writePrivate(path.join(root,'private/optimization-session.json'),data);return data.session;},value=>{const latest=value.optimizations[0],task=value.tasks.filter(t=>t.type==='optimization').at(-1);if(task?.status==='failed'||latest?.status==='optimization_failed')throw new Error('Optimization failed; see private/optimization-session.json');return latest && task?.status==='done' && latest.status!=='optimizing';},Math.min(900000,ctx.executionConfig.timeouts.caseMs),2000);
      record=complete.optimizations[0];assert.ok(record.diff.length);assert.deepEqual(Object.keys(record.candidateFiles).sort(),Object.keys(files).sort());for(const file of Object.keys(files).filter(f=>f!=='SKILL.md'))assert.equal(record.candidateFiles[file],files[file],`Unexpected change: ${file}`);assert.notEqual(record.candidateFiles['SKILL.md'],files['SKILL.md']);assert.ok(record.candidateFiles['SKILL.md'].startsWith(files['SKILL.md']),'Candidate changed existing Skill instructions rather than appending');assert.ok(record.candidateFiles['SKILL.md'].includes('E2E-SUMMARY'));assert.ok(record.staticEvaluationId);
      assert.equal(record.blockingIssues.length,0,'Candidate static quality gate failed');
      const {session: optimization} = await api(`/api/skill-opt/sessions/${encodeURIComponent(complete.optSessionId)}`);
      const blocks = optimization.messages.flatMap(message => JSON.parse(message.blocks));
      const verification=blocks.filter(b=>b.kind==='verification').at(-1);const skip=assertDatasetFreeVerification(verification?.detail);
      writePrivate(path.join(root,'private/verification.json'),verification);
      writePrivate(path.join(root,'private/candidate-files.json'),record.candidateFiles);writePrivate(path.join(root,'private/candidate.json'),record);assert.ok(!record.retestExperimentId,'Unexpected dataset-driven retest');assert.deepEqual(await datasets(),datasetSnapshot);
      await shot('optimization');return {recordId:record.id,status:record.status,sessionPreparation:'formal optimization initialization API only; real targeted request submitted via UI',candidateContentHash:record.candidateContentHash,staticEvaluationId:record.staticEvaluationId,sourceRefs:record.sourceRefs,behavioralVerification:skip,candidateHashes:assertSnapshot(record.candidateFiles,record.candidateFiles)};
    });
    await stage('candidate-run','隔离安装最终候选，以完全相同原任务直接运行，实际读取日志并生成正确四字段摘要',async()=>{candidate=await nativeRun('candidate',record.candidateFiles,true);assert.notEqual(candidate.taskId,baseline.taskId);return {...candidate,summary:assertFourFieldSummary(candidate.output)};});
    await stage('candidate-evaluation','页面对新 Trace 再建无数据集实验，配置与评估器一致，完成度 ≥80',async()=>{secondExperiment=await evaluate(candidate,'candidate');assert.deepEqual(secondExperiment.evaluatorConfigs,firstExperiment.evaluatorConfigs);assert.deepEqual(secondExperiment.evaluatorExecutionConfig,firstExperiment.evaluatorExecutionConfig);return secondExperiment;});
    await stage('persistence','刷新重开实验与优化结果，旧版/旧 Trace 不变，数据集内容和引用无新增',async()=>{
      for(const item of [firstExperiment,secondExperiment]){await reopenTraceExperiment(page,baseUrl,item);const detail=await api(`/api/experiments/${item.experimentId}?user=${encodeURIComponent(username)}`);assertTraceOnlyResult(detail,item===firstExperiment?baseline:candidate);}
      const preserved={};for(const file of Object.keys(files))preserved[file]=(await api(`/api/skills/${skill.id}/versions/${version}/files/${file}?user=${encodeURIComponent(username)}`)).content;assertSnapshot(files,preserved);
      const original=await api(`/api/observe/session?taskId=${baseline.taskId}`);assert.equal(semanticTraceHash(original.interactions),baseline.interactionHash);assert.deepEqual(await datasets(),datasetSnapshot);assert.deepEqual(await businessIds(),[baseline.taskId,candidate.taskId].sort());
      for(const request of datasetRequests)assert.ok(request.path==='/api/agent-datasets' && request.method==='GET' && request.view==='summary',`Unexpected dataset access ${request.method} ${request.path} (${request.view})`);
      const ui=await verifyOptimizationReopen(page,baseUrl,workSession.id,name,record.candidateContentHash);const restored=(await api(sessionApi(workSession.id))).session.optimizations.find(o=>o.id===record.id);assert.ok(restored);assertSnapshot(record.candidateFiles,restored.candidateFiles);await shot('persisted');const audit=await traceAudit();writePrivate(path.join(root,'private/dependency-audit.json'),{datasetRequests,unchangedDatasetIds:datasetSnapshot.map(d=>d.id),...audit});return {oldVersionPreserved:true,oldTracePreserved:true,experimentsReopened:true,candidatePreserved:true,optimizationUi:ui,datasetContentUnchanged:true,newDatasets:0,datasetRequests,...audit};
    });
    if (ctx.mode === 'mock') {
      await stage('diagnosis-plan', 'UUID 轨迹生成非空报告，核验固定基线、读取重试、重复点击和草案持久化', () => verifyTraceDiagnosisPlan(ctx, page));
      await stage('diagnosis-stop', '真实原生诊断工具运行中终止，停止状态持久化且没有发布报告', () => verifyDiagnosisStop(ctx, page));
    }
  } catch(error) {
    try { await page.screenshot({path:path.join(root,'failure.png'),fullPage:true,mask:[page.locator('input,textarea,code,pre')]});writePrivate(path.join(root,'private/failure-ui.txt'),await page.locator('body').innerText()); } catch {}
    throw error;
  } finally {
    const file=path.join(root,'private/browser-trace.zip');await context.tracing.stop({path:file});fs.chmodSync(file,0o600);await browser.close();
  }
}
