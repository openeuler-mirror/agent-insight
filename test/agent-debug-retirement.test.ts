import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as contracts from '@/lib/diagnosis/contracts';
import * as optimization from '@/lib/diagnosis/optimization';
import { agentDebugRunId } from '@/lib/diagnosis/run-id';

function serviceFixture(source: 'core' | 'trace') {
  const files = { 'SKILL.md': 'version 1' };
  const hash = contracts.contentHash(files);
  const runId = source === 'trace' ? '01234567-89ab-4cde-8fab-0123456789ab' : 'core-run';
  const skills = [{ name: 'skill', version: 1 as number | null, contentHash: hash as string | null }];
  const artifacts: any = {
    trajectory: { events: [{ event_id: 'e', step_index: 0, output: 'original evidence' }] },
    output: [{ step_index: 0, fm_list: [{ name: 'missing check', level: '高', fm_type: 'plan.test',
      development: { manifestation: { step_index: 0, event_id: 'e', note: 'manifestation' }, root_cause: { step_index: 0, event_id: 'e', note: 'cause' } },
      evidence: [{ event_id: 'e', quote: 'original evidence' }],
      fix: { actions: [{ dimension: 'skill', action: 'add check' }], verification: 'retest' },
    }] }],
  };
  const run: any = { id: runId, runId, status: 'done', generator: 'agent-debug-diagnosis:report', input_hash: 'input', inputHash: 'input',
    experiment_id: 'experiment', case_id: 'case', execution_id: 'execution', executionId: 'execution', rootId: 'root',
    snapshot: { skills }, report: { schema: 'agent-debug', artifacts },
  };
  const state = { accessible: true, revokeAfterPlan: false };
  const plans: any[] = [];
  const sessions = new Map<string, any>();
  const optimizations = new Map<string, any>();
  const events: string[] = [];
  async function verify() {
    events.push('verify');
    if (!state.accessible) throw new contracts.DiagnosisError('诊断来源无权访问', 403);
    return { valid: true };
  }
  let tail = Promise.resolve();
  const db: any = {
    skill: { findFirst: async ({ where }: any) => {
      assert.equal(where.user, 'owner');
      return where.name === 'skill' ? { id: 'skill-id' } : null;
    } },
    skillVersion: { findUnique: async ({ where }: any) => {
      assert.equal(where.skillId_version.skillId, 'skill-id');
      return where.skillId_version.version === 1 ? { version: 1, files: '[]' } : null;
    } },
    skillWorkbenchSession: {
      findFirst: async ({ where }: any) => { assert.equal(where.user, 'owner'); return sessions.get(where.id) ?? null; },
      create: async ({ data }: any) => { assert.equal(data.user, 'owner'); events.push('workbench'); sessions.set(data.id, data); return data; },
    },
    skillOptSession: { create: async ({ data }: any) => {
      assert.equal(data.user, 'owner');
      if (optimizations.has(data.id)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
      optimizations.set(data.id, data); return data;
    } },
    skillOptPlan: { create: async ({ data }: any) => {
      plans.push(data); events.push('plan');
      if (state.revokeAfterPlan) state.accessible = false;
      return data;
    } },
    $transaction: (action: Function) => {
      const operation = tail.then(async () => {
        const before = { plans: [...plans], sessions: new Map(sessions), optimizations: new Map(optimizations) };
        try { return await action(db); }
        catch (error) {
          plans.splice(0, plans.length, ...before.plans);
          sessions.clear(); before.sessions.forEach((value, key) => sessions.set(key, value));
          optimizations.clear(); before.optimizations.forEach((value, key) => optimizations.set(key, value));
          throw error;
        }
      });
      tail = operation.then(() => {}, () => {});
      return operation;
    },
  };
  const dependencies: Record<string, unknown> = {
    '@/lib/storage-core/experiments': { requireCoreExperimentContext: () => ({ actor: { username: 'owner' } }) },
    '@/lib/storage-core/diagnosis-consumer': {
      readCoreDiagnosis: async () => { assert.equal(source, 'core'); return run; }, verifyCoreDiagnosisSource: verify,
    },
    '@/lib/storage/prisma': { prismaRaw: db },
    '@/lib/diagnosis/core-run': { AGENT_DEBUG_GENERATOR: 'agent-debug-diagnosis:report' },
    '@/lib/diagnosis/optimization': optimization,
    '@/lib/engine/skill-opt/version-snapshot': { loadSkillVersionSnapshot: () => files },
    '@/lib/diagnosis/runs': {
      uuid: agentDebugRunId,
      getRun: (user: string) => { assert.equal(user, 'owner'); assert.equal(source, 'trace'); return run; },
      checkAccess: async (ids: string[]) => { assert.deepEqual(Array.from(ids), ['execution', 'root']); return verify(); },
      readRunInput: async () => ({ skills }),
      readArtifact: async (_user: string, _id: string, key: string) => JSON.stringify(artifacts[key]),
    },
    './contracts': contracts,
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/diagnosis/service.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (id: string) => {
    assert.ok(id in dependencies, id); return dependencies[id];
  } });
  const api = module.exports as { importDiagnosis: typeof import('@/lib/diagnosis/service').importDiagnosis };
  const input = { runId, findingIds: ['0:plan.test'], baseVersion: 1, expectedContentHash: hash, constraints: 'preserve API' };
  return { api, input, run, skills, files, artifacts, plans, sessions, optimizations, state, events };
}

for (const source of ['core', 'trace'] as const) {
  test(`${source} diagnosis imports the recorded baseline once and keeps source evidence and constraints`, async () => {
    const f = serviceFixture(source);
    const [first, repeated] = await Promise.all([
      f.api.importDiagnosis('forged', 'skill', f.input), f.api.importDiagnosis('forged', 'skill', f.input),
    ]);
    assert.deepEqual(first, repeated);
    assert.equal(f.plans.length, 1); assert.equal(f.sessions.size, 1); assert.equal(f.optimizations.size, 1);
    const plan = f.plans[0]; assert.equal(plan.status, 'draft'); assert.equal(plan.baseVersion, 1);
    assert.equal(plan.items.create.length, 1);
    const refs = JSON.parse(plan.items.create[0].sourceRefsJson);
    assert.equal(refs[0].reportVersion, 2); assert.equal(refs[0].id, f.input.runId);
    assert.equal(refs[0].inputHash, 'input'); assert.equal(refs[0].constraints, 'preserve API');
    assert.match(refs[0].finding.evidence, /original evidence/);
    assert.equal(refs.some((ref: any) => ref.type === 'trace'), source === 'trace');
    assert.equal([...f.sessions.values()][0].workVersion, 1);
    assert.ok(f.events.indexOf('verify') < f.events.indexOf('plan'));
    f.state.accessible = false;
    await assert.rejects(f.api.importDiagnosis('owner', 'skill', f.input), { status: 403 });
  });

  const invalid: Array<[string, (fixture: ReturnType<typeof serviceFixture>) => void, RegExp]> = [
    ['missing invocation', f => { f.skills.splice(0); }, /未记录调用/],
    ['missing execution version', f => { f.skills[0].version = null; }, /执行版本未记录/],
    ['wrong execution version', f => { f.input.baseVersion = 2; }, /执行时 Skill 版本/],
    ['missing content hash', f => { f.skills[0].contentHash = null; }, /缺少内容校验信息/],
    ['changed stored baseline', f => { f.files['SKILL.md'] = 'changed'; }, /基线已变化/],
    ['wrong client hash', f => { f.input.expectedContentHash = 'b'.repeat(64); }, /基线已变化/],
    ['foreign finding', f => { f.input.findingIds = ['foreign']; }, /不属于该诊断报告/],
    ['missing root', f => { f.artifacts.output[0].fm_list[0].development.root_cause = null; }, /根因证据/],
    ['no Skill action', f => { f.artifacts.output[0].fm_list[0].fix.actions[0].dimension = 'runtime'; }, /没有 Skill 修复建议/],
    ['unfinished report', f => { f.run.status = 'running'; }, /诊断尚未完成/],
  ];
  for (const [name, change, message] of invalid) test(`${source} import rejects ${name} without creating a draft`, async () => {
    const f = serviceFixture(source); change(f);
    await assert.rejects(f.api.importDiagnosis('owner', 'skill', f.input), message);
    assert.equal(f.plans.length, 0); assert.equal(f.sessions.size, 0);
  });

  test(`${source} import rolls back if access is revoked between source verification and persistence`, async () => {
    const f = serviceFixture(source); f.state.revokeAfterPlan = true;
    await assert.rejects(f.api.importDiagnosis('owner', 'skill', f.input), { status: 403 });
    assert.equal(f.plans.length, 0); assert.equal(f.sessions.size, 0); assert.equal(f.optimizations.size, 0);
  });
}

test('retired reports cannot be imported into a new optimization plan', async () => {
  const f = serviceFixture('core'); f.run.generator = 'retired';
  await assert.rejects(f.api.importDiagnosis('owner', 'skill', f.input), { status: 410 });
  assert.equal(f.plans.length, 0);
});

test('runtime sources use the current Skill under its original name without the retired engine or public endpoints', () => {
  assert.match(readFileSync('skills/agent-debug-diagnosis/SKILL.md', 'utf8'), /^name: agent-debug-diagnosis$/m);
  assert.equal(existsSync('skills/agent-debug-diagnosis/scripts/diagnosis_stage.py'), true);
  for (const file of ['src/lib/engine/agent-debug', 'skills/agent-debug-diagnosis/scripts/agentdebug_static.py', 'skills/agent-debug-diagnosis/detectors', 'src/app/api/fault/diagnosis', 'src/app/api/diagnosis-runs', 'src/app/api/observe/executions/[executionId]/agent-debug']) {
    assert.equal(existsSync(file), false, file);
  }
  function inspect(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) inspect(file);
      else if (/\.tsx?$/.test(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /engine\/agent-debug|\/api\/fault\/diagnosis\//, file);
    }
  }
  inspect('src');
});
