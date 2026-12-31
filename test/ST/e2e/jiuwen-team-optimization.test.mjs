// node --test test/ST/e2e/jiuwen-team-optimization.test.mjs
// In-process integration. The enterprise gateway, model, queue and persistence are isolated.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createRequire } from 'node:module';
import 'tsx/cjs';
const require = createRequire(import.meta.url);
const { evaluateExperimentCase } = require('../../../packages/core/evaluation/application/experiments.ts');
const { createTeamReplay } = require('../../../packages/core/evaluation/application/team-replay.ts');
const { experimentView } = require('../../../packages/core/evaluation/application/experiment-records.ts');
const { teamChecks } = require('../../../extensions/evaluation/evaluators/trajectory-judges/team-checks.ts');
const { reviewTeamSkills } = require('../../../extensions/diagnosis/analyzers/diagnosis/team-skills.ts');
const { caseDiagnosisContext } = require('../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts');
const { diagnosisRunCapabilities, diagnosisOptimizationEvidence } = require('../../../packages/core/diagnosis/application/diagnosis-optimization-evidence.ts');
const { diagnosisSkillGroups } = require('../../../apps/web/src/lib/modules/diagnosis/diagnosis-navigation.ts');
const { verificationSelection, sourcePointRef } = require('../../../apps/web/src/lib/modules/optimization/experiment-optimization.ts');
const { createDiagnosisPointReader, createSourceVerification } = require('../../../packages/core/optimization/application/source-verification.ts');
const { createSkillCandidates } = require('../../../packages/core/optimization/application/skill-candidates.ts');
const { filesDigest } = require('../../../packages/core/optimization/validation/skill-workspace-input.ts');

const ctx = { workspaceId: 'test', projectId: 'test', principalId: 'owner', requestId: 'test' };
const files = { 'SKILL.md': 'Send only A' };
const baseline = { name: 'inspect', version: 1, digest: filesDigest(files) };
const asset = { id: 'skill', revision: '1', digest: baseline.digest };
const deviceSelection = { clientId: 'original-client', platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'b'.repeat(32), model: 'original-model' };
const evaluator = { key: teamChecks.key, version: teamChecks.version };
const unexpected = () => assert.fail('Unexpected execution');

function evidence(traceId, member, validIds) {
  const snapshot = { traceId, revision: 'r', artifact: { id: traceId, revision: '1', digest: baseline.digest } };
  const span = (spanId, parentSpanId, owner, attributes) => ({
    traceId, spanId, parentSpanId, name: spanId, startTimeUnixNano: spanId === 'receipt' ? '300' : '100',
    endTimeUnixNano: spanId === 'load' ? '200' : '500', attributes: {
      'service.name': 'jiuwenswarm-agent', 'openjiuwen.execution.subject.id': owner,
      'openjiuwen.execution.subject.kind': owner === 'leader' ? 'team_leader' : 'team_member', ...attributes,
    },
  });
  const agent = { 'gen_ai.operation.name': 'invoke_agent', 'agent_insight.team.coverage': 'native' };
  const spans = [span('root', undefined, 'leader', agent), span('worker', 'root', member, agent),
    span('load', 'worker', member, { kind: 'skill', 'skill.name': 'inspect', 'gen_ai.tool.name': 'skill_tool',
      'gen_ai.tool.call.arguments': { skill_name: 'inspect' }, 'evaluation.team.evidence': 'team.history.get',
      'agent_insight.native.span_id': 'native-load', 'agent_insight.native.trace_id': 'native',
      'gen_ai.tool.call.result': { success: true, data: { skill_content: files['SKILL.md'] } } }),
    span('receipt', 'worker', member, { kind: 'tool', 'gen_ai.tool.name': 'send_message',
      'gen_ai.tool.call.arguments': { to: 'leader', content: { validIds } }, 'gen_ai.tool.call.result': { success: true } })];
  const team = { revision: 'team', traceRevision: snapshot.revision, incomplete: false, members: [] };
  return { spans, team, trajectory: snapshot, snapshot,
    reader: { read: async () => ({ items: spans }), readTeam: async () => team } };
}

for (const kind of ['agent_group', 'swarm_skill']) for (const passes of [true, false]) {
  test(kind + ' dispatch → score → diagnose → optimize → ' + (passes ? 'verified publication' : 'blocked publication'), async () => {
    const member = kind === 'agent_group' ? 'qc801' : 'auditor';
    const collaboration = { mode: 'team', assetRef: { kind, name: 'dispatch', roles: [{ id: member, skills: ['inspect'] }] } };
    const sourceId = randomUUID();
    const cases = ['failure', 'control'].map(id => ({ id, input: 'Inspect ' + id, reference: 'A,B',
      referenceTrajectory: { teamChecks: [{ member, label: 'Both IDs', tool: 'send_message',
        validIds: { expected: ['A', 'B'] }, rule: files['SKILL.md'] }] } }));
    const source = { mode: 'device_execute_then_score', executionTarget: 'device', runtimeVersion: '6', collaboration,
      cases, evaluators: [evaluator], deviceSelection, agentTimeoutSeconds: 90, concurrency: 1 };
    const plans = new Map([[sourceId, source]]);
    const reports = new Map(), traces = new Map(), dispatches = [];
    async function execute(_, id) {
      const plan = plans.get(id);
      const results = [];
      for (const item of plan.cases) {
        const runtime = { key: 'device', async executeCase(_, input) {
          assert.deepEqual(input.deviceSelection, deviceSelection);
          assert.deepEqual(input.collaboration.assetRef, collaboration.assetRef);
          assert.equal(input.prompt, item.input);
          const trial = input.collaboration.trial;
          if (id !== sourceId) {
            assert.equal(trial.member, member);
            assert.equal(trial.skill.files['SKILL.md'], 'Send both A and B');
          }
          dispatches.push(item.id);
          const traceId = randomUUID();
          // A gain on another case must not mask failure on the selected case.
          const ids = item.id === 'control' ? (passes || trial ? ['A', 'B'] : ['A']) : trial && passes ? ['A', 'B'] : ['A'];
          traces.set(traceId, evidence(traceId, member, ids));
          return { text: JSON.stringify({ validIds: ids }), traceId };
        } };
        results.push(...await evaluateExperimentCase(ctx, id, item, [teamChecks], runtime, plan.deviceSelection,
          async (_, traceId, _artifact, _key, includeTeam) => {
            assert.equal(includeTeam, true);
            return traces.get(traceId);
          }, ctx.principalId, plan, plan));
      }
      reports.set(id, { experiment: { id, name: kind, state: 'completed' }, results });
    }
    await execute(ctx, sourceId);
    const results = reports.get(sourceId).results;
    assert.deepEqual(results.map(r => r.score), [0, passes ? 100 : 0]);
    const { traceId } = results[0];
    const frozen = traces.get(traceId);
    const snapshot = { experimentId: sourceId, caseId: cases[0].id, inputHash: 'h', input: cases[0].input,
      actualOutput: results[0].actualOutput, referenceOutput: 'A,B', traceId, traceRevision: 'r', interactionCount: 1,
      results: [{ ...results[0], id: 'score', evaluator: evaluator.key, version: evaluator.version }] };
    const findings = [];
    const teamSkills = await reviewTeamSkills({ context: ctx, ...frozen, evidence: [frozen.snapshot], skills: [], findings,
      snapshot, resolve: async (_, name, _time, loaded) => name === baseline.name && loaded.get('SKILL.md') === files['SKILL.md'] ? baseline : undefined });
    assert.equal(findings.length, 1);
    const diagnosis = { id: 'diagnosis', state: 'completed', contexts: [caseDiagnosisContext(snapshot)], findings,
      protocol: { binding: { descriptor: { ref: { key: 'team-evidence' } } }, input: {}, result: { report: { payload: { teamSkills } } } } };
    diagnosis.capabilities = diagnosisRunCapabilities(diagnosis);
    const [group] = diagnosisSkillGroups(diagnosis);
    assert.equal(group.href, '/skill-opt/inspect/1?diagnosis=diagnosis&finding=0');
    const catalog = { getVersion: async () => ({ ...baseline, skill: asset }), resolveVersion: async () => ({ ...baseline, files }) };
    const runs = { listRuns: async () => ({ items: [diagnosis] }), getRun: async () => diagnosis };
    let used = 4;
    const team = createTeamReplay({
      readExperimentPlan: async (_, id) => plans.get(id),
      experiments: { report: async (_, id) => reports.get(id), start: execute,
        listDeviceExecutionTargets: async () => ({ agents: [{ targets: [{ ...deviceSelection, targetKey: source.executionTarget,
          supportsGenericTrace: true, models: [{ id: deviceSelection.model }], teamAssets: [collaboration.assetRef],
          teamQuota: { used, limit: 5, observedAt: Date.now() } }] }] }) },
      ordinaryRecords: { findCreate: async () => undefined, create: async (_, row) => {
        plans.set(row.id, row.plan);
        const view = experimentView(row);
        assert.ok(!JSON.stringify(view).includes('Send both'));
        return view;
      } },
    });
    const candidates = new Map();
    let published = false, proof;
    const records = {
      get: async (_, id) => candidates.get(id),
      put: async (_, row) => { candidates.set(row.id, row); return row; },
      updateWithSession: async (_, id, fn) => fn(candidates.get(id), {}),
      update: async (_, id, fn) => fn(candidates.get(id), async () => {
        published = true; return { version: { version: 2 } };
      }),
    };
    const readProof = async () => proof;
    let independentSource;
    const workflow = createSourceVerification({
      ...createDiagnosisPointReader({ catalog, runs, evidence: diagnosisOptimizationEvidence }),
      catalog, records, runtime: { team, diagnosisSource: async () => independentSource, start: unexpected, result: unexpected, source: unexpected, cancel: unexpected },
      generate: async (_, input) => {
        assert.equal(input.constraints, 'Only update receipt');
        return { summary: 'Fix receipt', files: { 'SKILL.md': 'Send both A and B' } };
      },
      assertSafe() {}, inspect: () => ({ highIssueCount: 0 }), readProof,
      enqueue: async () => ({ id: 'source-retest-test', state: 'queued' }),
    });
    const { points } = await workflow.listDiagnosisPoints(ctx, 'inspect', 1);
    assert.equal(points[0].team.executionSpanId, 'worker');
    assert.equal(points[0].team.traceId, traceId);
    const { valid, plan, total } = verificationSelection(points, [], [], new Map());
    assert.equal(valid, false);
    assert.equal(total, 0);
    assert.deepEqual(plan.sources, []);
    const refs = points.map(sourcePointRef);
    await assert.rejects(workflow.proposeFromExperiments(ctx, asset, refs, 'Only update receipt', 'invalid', 'platform'));
    const { id: manual } = await workflow.proposeFromExperiments(ctx, asset, refs, 'Only update receipt', 'manual', 'manual');
    const service = createSkillCandidates({ records, catalog, queue: { read: readProof }, inspect: () => ({ highIssueCount: 0 }),
      assertSingleAgentSource: unexpected });
    const candidate = candidates.get(manual);
    assert.equal(candidate.requiresTeamRetest, undefined);
    assert.equal(candidate.hasRetestableSource, false);
    await assert.rejects(service.publishCandidate(ctx, baseline.name, manual));
    const settings = { sources: [sourceId], maxRounds: 1, scoreThreshold: 80, protect: true, goal: 100, early: true, patience: 0 };
    await assert.rejects(workflow.verifyFromExperiments(ctx, manual, settings, 'manual'));
    await service.confirmManualVerification(ctx, baseline.name, manual);
    await service.publishCandidate(ctx, baseline.name, manual);
    assert.equal(published, true);
    published = false;
    assert.deepEqual(dispatches, ['failure', 'control']);

    // A separate, independently validated source can still enable standard single-Skill verification.
    independentSource = { id: sourceId, name: 'single', skill: baseline.name, version: 1, caseCount: 2,
      failedCases: new Map([['failure', traceId]]), traceSource: 'generate', digest: 'single-source' };
    const available = await workflow.listDiagnosisPoints(ctx, 'inspect', 1);
    assert.equal(verificationSelection(available.points, [], [], new Map()).valid, true);
    const { id: single } = await workflow.proposeFromExperiments(ctx, asset, refs, 'Only update receipt', 'single', 'platform');
    assert.equal(candidates.get(single).requiresTeamRetest, undefined);
    assert.equal(candidates.get(single).hasRetestableSource, true);
    independentSource = undefined;

    // Only an already queued legacy record can reach the full-team replay adapter.
    const archived = await team(baseline, points[0].team).diagnosisSource(ctx, sourceId);
    const id = 'candidate-legacy', task = { id: 'source-retest-legacy', state: 'queued' };
    candidates.set(id, { ...candidates.get(single), id, requiresTeamRetest: true, retestProofId: task.id,
      diagnosisSourceDigests: { [sourceId]: archived.digest },
      workflow: { points: points.map(p => ({ ...p, traceSource: 'generate' })), settings, rounds: [] } });
    await assert.rejects(service.confirmManualVerification(ctx, baseline.name, id));
    await assert.rejects(service.publishCandidate(ctx, baseline.name, id));
    await assert.rejects(workflow.verifyFromExperiments(ctx, id, settings, 'new'),
      error => error.definition?.code === 'OPTIMIZATION_TEAM_RETEST_REQUIRED');
    const old = results[0].teamSnapshot;
    results[0].teamSnapshot = { ...old, revision: 'changed' };
    await assert.rejects(workflow.run(ctx, id, task.id));
    results[0].teamSnapshot = old;
    await assert.rejects(workflow.run(ctx, id, task.id), error => error.definition?.code === 'EXPERIMENT_TEAM_CAPACITY');
    assert.equal(plans.size, 1);
    used = 3;
    proof = { ...task, state: 'succeeded', result: await workflow.run(ctx, id, task.id) };
    assert.equal(proof.result.passed, passes);
    assert.deepEqual(dispatches, ['failure', 'control', 'failure', 'control']);
    if (passes) await service.publishCandidate(ctx, baseline.name, id);
    else await assert.rejects(service.publishCandidate(ctx, baseline.name, id));
    assert.equal(published, passes);
    assert.equal(source.teamReplay, undefined);
  });
}
