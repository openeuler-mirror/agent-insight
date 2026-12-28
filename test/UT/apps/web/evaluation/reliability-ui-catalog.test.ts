import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import {
  RELIABILITY_SUBTYPE_EXAMPLES,
  reliabilityClassDescription,
  reliabilityClassLabel,
  reliabilityConditionLabel,
  reliabilitySubtypeDescription,
} from '../../../../../apps/web/src/lib/modules/evaluation/harbor-reliability';

interface CatalogPayload {
  classes: Array<{ key: string; label: string; defaults: string[] }>;
  conditions: Array<{ name: string; class: string; hook: 'tool.before' | 'tool.after'; summary: string }>;
}

test('every catalog class and subtype has zh/en copy and examples match Python perturbation output', () => {
  const repoRoot = path.resolve(__dirname, '../../../../..');
  const harborRoot = path.join(repoRoot, 'extensions/evaluation/benchmarks/harbor');
  const unescapeNewlines = (text: string) => text.replace(/\\n/g, '\n');
  const samples = Object.fromEntries(
    Object.entries(RELIABILITY_SUBTYPE_EXAMPLES).map(([name, example]) => [
      name,
      unescapeNewlines(example.before ?? ''),
    ]),
  );

  const script = `
import json, sys
sys.path.insert(0, sys.argv[1])
from reliability import catalog
from reliability.hook.perturbations import REGISTRY

samples = json.loads(sys.argv[2])
cat = catalog()
outputs = {}
for item in cat["conditions"]:
    name = item["name"]
    perturbation = REGISTRY[name]
    if perturbation.hook == "tool.before":
        decision = perturbation.apply({"arguments": {}}, {"method": name})
        outputs[name] = decision.message
    else:
        decision = perturbation.apply({"text": samples.get(name, "")}, {"method": name})
        outputs[name] = None if decision is None else decision.payload.get("text")
print(json.dumps({"catalog": cat, "outputs": outputs}, ensure_ascii=False))
`;

  const result = JSON.parse(
    execFileSync('python3', ['-I', '-c', script, harborRoot, JSON.stringify(samples)], {
      cwd: repoRoot,
      encoding: 'utf8',
    }),
  ) as { catalog: CatalogPayload; outputs: Record<string, string | null> };

  const zh = createTranslator('zh');
  const en = createTranslator('en');

  for (const group of result.catalog.classes) {
    assert.notEqual(reliabilityClassLabel(group.key, zh), group.key, `zh label missing for class ${group.key}`);
    assert.notEqual(reliabilityClassLabel(group.key, en), group.key, `en label missing for class ${group.key}`);
    assert.ok(reliabilityClassDescription(group.key, zh), `zh description missing for class ${group.key}`);
    assert.ok(reliabilityClassDescription(group.key, en), `en description missing for class ${group.key}`);
  }

  assert.deepEqual(
    Object.keys(RELIABILITY_SUBTYPE_EXAMPLES).sort(),
    result.catalog.conditions.map(item => item.name).sort(),
    'RELIABILITY_SUBTYPE_EXAMPLES keys match Python catalog conditions',
  );

  for (const cond of result.catalog.conditions) {
    const example = RELIABILITY_SUBTYPE_EXAMPLES[cond.name];
    assert.ok(example, `example missing for ${cond.name}`);
    assert.equal(example.hook, cond.hook, `hook mismatch for ${cond.name}`);
    assert.notEqual(reliabilityConditionLabel(cond.name, undefined, zh), cond.name, `zh label missing for ${cond.name}`);
    assert.notEqual(reliabilityConditionLabel(cond.name, undefined, en), cond.name, `en label missing for ${cond.name}`);
    assert.ok(reliabilitySubtypeDescription(cond.name, zh), `zh description missing for ${cond.name}`);
    assert.ok(reliabilitySubtypeDescription(cond.name, en), `en description missing for ${cond.name}`);

    const shownAfter = example.emptyOutput ? '' : unescapeNewlines(example.after);
    assert.equal(shownAfter, result.outputs[cond.name], `${cond.name}: UI example matches Python perturbation output`);
  }
});

test('web UI components preserve timeoutSeconds upper bound 3600 and reliability constraints', () => {
  const repoRoot = path.resolve(__dirname, '../../../../..');
  const readWeb = (rel: string) => fs.readFileSync(path.join(repoRoot, 'apps/web/src', rel), 'utf8');

  const benchmarkApi = readWeb('lib/api/modules/evaluation/benchmark.ts');
  assert.match(benchmarkApi, /timeoutSeconds <= \(allowsTaskTimeout \? 86_400 : 3600\)/);

  const benchmarkForm = readWeb('components/modules/evaluation/BenchmarkExperimentForm.tsx');
  const fields = readWeb('components/modules/evaluation/ExperimentExecutionFields.tsx');
  assert.match(fields, /minTimeout = 30/);
  assert.match(fields, /min=\{minTimeout\} max=\{maxTimeout\}/);
  assert.match(benchmarkForm, /maxTimeout=\{usesTaskTimeout \? 86400 : 3600\}/);
  assert.match(benchmarkForm, /const supportsAdditional = benchmark\?\.supportsAdditionalEvaluators/);
  assert.match(benchmarkForm, /additionalEvaluators\.length && \{ additionalEvaluators \}/);

  const report = readWeb('components/modules/evaluation/HarborExperimentReport.tsx');
  assert.match(report, /<ReliabilityPanel summary=\{report\.reliability\} \/>/);
  assert.match(report, /item\.canDelete !== false/);
  assert.match(report, /<ReliabilityCaseResult item=\{item\} \/>/);

  const panel = readWeb('components/modules/evaluation/ReliabilityPanel.tsx');
  assert.match(report, /api\.report\(projectId, id, \{ page, pageSize, caseId, condition, class: perturbationClass \}/);
  assert.match(panel, /<ConditionTable summary=\{summary\} \/>/);
  assert.match(panel, /row\.comparableRuns\?\.baseline/);
  assert.match(panel, /row\.comparableRuns\?\.perturbed/);
  assert.match(panel, /\{row\.tasks\}/);
  assert.match(panel, /'evaluation\.reliability\.hookCheckFailed'/);
  assert.match(panel, /\{check\.check\}/);

  const picker = readWeb('components/modules/evaluation/ReliabilityClassPicker.tsx');
  assert.match(picker, /beforePerturbation/);
  assert.match(picker, /afterPerturbation/);

  const workspace = readWeb('components/modules/evaluation/ExperimentWorkspace.tsx');
  assert.match(workspace, /!isReliabilityExperiment/);

  const caseDetail = readWeb('components/modules/evaluation/HarborExperimentCaseDetail.tsx');
  assert.match(caseDetail, /<ReliabilityEvidenceCard reliability=\{item\.reliability\} \/>/);
  assert.match(caseDetail, /harborCaseEvidence\(item\)/);
  assert.match(caseDetail, /reliabilityArtifacts\.map\(/);
});
