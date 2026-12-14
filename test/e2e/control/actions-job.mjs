import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command } from '../shared/runtime.mjs';
import { recordPreparationFailure } from './actions-phase.mjs';

export function assertJobContainer(cgroup = fs.readFileSync('/proc/self/cgroup','utf8')) {
  assert.match(cgroup,/kubepods/,'Actions execution requires a Kubernetes Job container');
}

function git(cwd,args) {
  const result=spawnSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr||'Git source preparation failed');return result.stdout.trim();
}

export async function prepareActionsJob({checkout=process.cwd(),imageRoot='/opt',envFile=process.env.ATOMGIT_ENV,phase,runId,expectedSha,dependencyMode=process.env.E2E_DEPENDENCY_MODE||'project-lockfile',jobRoot,run=command}) {
  assert.ok(['build','ut','case','collect'].includes(phase),'Unknown Actions job phase');
  assert.match(runId||'',/^[a-z0-9-]{1,80}$/,'Invalid Actions run ID');
  assert.ok(path.isAbsolute(envFile||''),'Actions environment file is required');
  assert.ok(['image','lockfile','project-lockfile'].includes(dependencyMode),'Unknown Actions dependency mode');
  const testedSha=git(checkout,['rev-parse','HEAD']);
  if(expectedSha)assert.equal(testedSha,expectedSha,'Job checked out a different source commit');
  const root=jobRoot||fs.mkdtempSync(path.join(checkout,'.atomgit-e2e.')),project=path.join(root,'source');
  fs.mkdirSync(project);git(project,['init','-q']);git(project,['fetch','--no-tags','--depth=1',checkout,testedSha]);git(project,['checkout','--detach',testedSha]);
  const env={E2E_CI_ROOT:root,E2E_CI_SOURCE:project,E2E_CI_TESTED_SHA:testedSha,E2E_CI_RUN_ID:runId,E2E_ISOLATED_CONTAINER:'1',E2E_ATOMGIT_JOB:'1'};
  if(phase!=='collect') {
    const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const locks=[['package-lock.json','dependencies',''],['test/e2e/package-lock.json','e2e','test/e2e']].map(([source,image,prefix])=>({source,image,prefix,digest:hash(path.join(project,source)),matches:hash(path.join(project,source))===hash(path.join(imageRoot,image,'package-lock.json'))}));
    for(const lock of locks)if(dependencyMode==='image'||dependencyMode==='project-lockfile'&&lock.prefix)assert.ok(lock.matches,`${lock.source} differs from the fixed image; rebuild the image`);
    for(const lock of locks) {
      const directory=path.join(project,lock.prefix);
      if(lock.matches)fs.cpSync(path.join(imageRoot,lock.image,'node_modules'),path.join(directory,'node_modules'),{recursive:true,verbatimSymlinks:true});
      else if(dependencyMode==='project-lockfile'){
        fs.cpSync(path.join(imageRoot,lock.image,'node_modules'),path.join(directory,'node_modules'),{recursive:true,verbatimSymlinks:true});
      } else {
        const home=path.join(root,'dependency-home');fs.mkdirSync(home,{mode:0o700,recursive:true});
        const install=()=>run('npm',['ci','--legacy-peer-deps','--ignore-scripts','--no-audit','--no-fund','--prefer-offline','--maxsockets=8','--fetch-retries=1','--fetch-timeout=120000'],{cwd:directory,env:{PATH:process.env.PATH,HOME:home,npm_config_cache:path.join(root,'dependency-cache'),npm_config_registry:'https://registry.npmjs.org',npm_config_offline:'false',npm_config_userconfig:path.join(home,'empty.npmrc')},log:path.join(root,'dependency-install.log'),maxLogBytes:2*1024*1024,timeout:600000});
        let installed=await install();
        if(installed.code!==0&&/\b(EIDLETIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH)\b/.test(installed.output||'')) {
          console.log('Retrying locked dependency installation after a network failure:',lock.source);installed=await install();
        }
        assert.equal(installed.code,0,`Locked dependency installation failed for ${lock.source}; see dependency-install.log`);
      }
      assert.equal(hash(path.join(project,lock.source)),lock.digest,'Dependency preparation changed the lockfile');
      console.log('Actions dependencies:',JSON.stringify({lockfile:lock.source,sha256:lock.digest,source:lock.matches?'image':'npm-ci'}));
    }
    fs.mkdirSync(path.join(project,'exclude/core-e2e/runtime/v2'),{recursive:true});
    fs.symlinkSync(path.join(imageRoot,'opencode-v2/node_modules'),path.join(project,'exclude/core-e2e/runtime/v2/node_modules'));
    const cache=path.join(project,'exclude/core-e2e/cache/npm');
    fs.cpSync(path.join(imageRoot,'fi-npm-cache'),cache,{recursive:true,verbatimSymlinks:true});
    Object.assign(env,{PLAYWRIGHT_BROWSERS_PATH:path.join(imageRoot,'browsers'),E2E_BROWSER_CHANNEL:'chromium',E2E_PYTHON:'/usr/bin/python3',AGENT_INSIGHT_RAS_PYTHON:path.join(imageRoot,'e2e-python/bin/python'),E2E_NPM_OFFLINE:'1',E2E_PREPARED_PLUGIN_DIR:path.join(imageRoot,'ras-plugin'),PIP_NO_INDEX:'1',PIP_FIND_LINKS:path.join(imageRoot,'wheels'),npm_config_cache:cache,npm_config_registry:'https://registry.npmjs.org',E2E_NPM_REGISTRY:'https://registry.npmjs.org',npm_config_offline:'true'});
    if (phase === 'case') env.E2E_STORAGE_PYTHON = path.join(imageRoot, 'e2e-python/bin/python');
    const home=path.join(root,'prisma-home');fs.mkdirSync(home,{mode:0o700});
    if(dependencyMode==='project-lockfile'&&!locks[0].matches) {
      console.log('Project dependency lock changed; installing the checked-out lock in isolation');
      const installed=await run('npm',['ci','--ignore-scripts','--include=dev','--no-audit','--no-fund'],{
        cwd:project,env:{PATH:process.env.PATH,HOME:home,npm_config_registry:'https://registry.npmjs.org',npm_config_cache:path.join(root,'dependency-cache')},timeout:600000,
      });
      assert.equal(installed.code,0,'Installing the checked-out dependency lock failed');
      assert.equal(hash(path.join(project,locks[0].source)),locks[0].digest,'Dependency preparation changed the lockfile');
    }
    const started=performance.now();
    const generated=await run(process.execPath,['node_modules/prisma/build/index.js','generate','--schema','prisma/schema.prisma'],{cwd:project,env:{PATH:process.env.PATH,...env,HOME:home,DATABASE_URL:`file:${path.join(home,'generate-only.db')}`,PRISMA_GENERATE_SKIP_AUTOINSTALL:'true',CHECKPOINT_DISABLE:'1'},timeout:120000});
    console.log(`Actions Prisma Client generation: ${Math.round(performance.now()-started)}ms`);
    assert.equal(generated.code,0,'Prisma Client generation failed');
    const built=await run('npm',['run','compile','--prefix','scripts/trae-collector'],{cwd:project,env:{PATH:process.env.PATH,...env},timeout:120000});
    assert.equal(built.code,0,'TRAE collector preparation failed');
  }
  fs.appendFileSync(envFile,Object.entries(env).map(([key,value])=>`${key}=${value}\n`).join(''));
  return {root,project,testedSha,env};
}

export async function prepareActionsJobWithReport(options) {
  assert.ok(['build','ut','case','collect'].includes(options.phase),'Unknown Actions job phase');
  assert.match(options.runId||'',/^[a-z0-9-]{1,80}$/,'Invalid Actions run ID');
  const envFile=options.envFile||process.env.ATOMGIT_ENV;
  assert.ok(path.isAbsolute(envFile||''),'Actions environment file is required');
  const checkout=options.checkout||process.cwd(),root=fs.mkdtempSync(path.join(checkout,'.atomgit-e2e.'));
  try { return await prepareActionsJob({...options,jobRoot:root}); }
  catch(error) {
    const testedSha=git(checkout,['rev-parse','HEAD']);
    fs.appendFileSync(envFile,`E2E_CI_ROOT=${root}\nE2E_CI_SOURCE=${checkout}\nE2E_CI_TESTED_SHA=${testedSha}\nE2E_CI_RUN_ID=${options.runId}\n`);
    recordPreparationFailure({root,project:checkout,phase:options.phase,runId:options.runId,testedSha,env:process.env},error);
    throw error;
  }
}

export async function verifyActionsRuntime({project,imageRoot='/opt',run=command,env=process.env}) {
  if(spawnSync('ps',['-eo','pid=,ppid='],{stdio:'ignore'}).status!==0) {
    for(const args of [['-o','Acquire::Retries=2','-o','Acquire::http::Timeout=30','update'],['-o','Acquire::Retries=2','-o','Acquire::http::Timeout=30','install','-y','--no-install-recommends','procps']]) {
      const installed=await run('apt-get',args,{cwd:project,env,timeout:180000});assert.equal(installed.code,0,'Process cleanup tools unavailable');
    }
  }
  for(const [bin,args] of [['python3',['--version']],[path.join(imageRoot,'e2e-python/bin/python'),['-c','import yaml, pydantic; print("RAS Python dependencies ready")']],['pwsh',['-NoProfile','-NonInteractive','-Command','$PSVersionTable.PSVersion.ToString()']]]) {
    const checked=await run(bin,args,{cwd:project,env,timeout:60000});assert.equal(checked.code,0,'Required native tool unavailable');
  }
  const script="import assert from 'node:assert/strict';import {chromium} from './test/e2e/node_modules/playwright/index.mjs';const browser=await chromium.launch({channel:'chromium',headless:true});try{const page=await browser.newPage();await page.goto('data:text/html,<title>Agent Insight CI</title>');assert.equal(await page.title(),'Agent Insight CI');console.log('Chromium smoke passed:',browser.version());}finally{await browser.close();}";
  const browser=await run(process.execPath,['--input-type=module','-e',script],{cwd:project,env,timeout:60000});assert.equal(browser.code,0,'Preinstalled Chromium unavailable');
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const {values}=parseArgs({options:{phase:{type:'string'},'run-id':{type:'string'},'verify-runtime':{type:'boolean'}}});
    assertJobContainer();
    if(values['verify-runtime'])await verifyActionsRuntime({project:process.env.E2E_CI_SOURCE});
    else {
      const prepared=await prepareActionsJobWithReport({phase:values.phase,runId:values['run-id'],expectedSha:process.env.E2E_EXPECTED_SHA});
      console.log('Actions job prepared:',JSON.stringify({phase:values.phase,testedSha:prepared.testedSha,runId:values['run-id']}));
    }
  } catch(error) {console.error('Actions job preparation failed:',error.message);process.exitCode=1;}
}
