import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { skillEvaluationHref, selectSkillForEvaluation } from '../../../../../apps/web/src/lib/modules/evaluation/skill-evaluation-navigation';

test('an explicit Skill scope never falls back to the wrong Skill on a different page', () => {
  const first = { name: 'first' };
  const requested = { name: 'requested' };
  assert.equal(selectSkillForEvaluation([first], ''), first);
  assert.equal(selectSkillForEvaluation([first], 'requested', first), undefined);
  assert.equal(selectSkillForEvaluation([first], 'requested', requested), requested);
  assert.equal(selectSkillForEvaluation([first, requested], 'requested'), requested);
});

test('Skill evaluation locations retain exact names and version zero', () => {
  const url = new URL(skillEvaluationHref('含空格 Skill', 0, true), 'http://example.test');
  assert.equal(url.pathname, '/skill-eval');
  assert.deepEqual(Object.fromEntries(url.searchParams), { skill: '含空格 Skill', version: '0', view: 'static' });
});

test('a legacy evaluation link without a specific Skill goes to the experiments list', () => {
  assert.equal(skillEvaluationHref('', undefined, false), '/experiments');
  assert.equal(skillEvaluationHref('', 2, true), '/experiments');
});

test('Embedded reports open ordinary and Harbor cases in place and keep standalone links', () => {
  const component = (name: string) => readFileSync(resolve(__dirname,
    '../../../../../apps/web/src/components/modules/evaluation', name + '.tsx'), 'utf8');
  const workspace = component('ExperimentWorkspace');
  assert.match(workspace, /const onOpenCase = embedded \? openCase : undefined/);
  for (const report of ['ExperimentReportAnalytics', 'HarborExperimentReport']) {
    assert.match(workspace, new RegExp('<' + report + '[^>]*onOpenCase=\\{onOpenCase\\}'));
    assert.match(component(report), /<CaseDetailsLink[^>]*onOpenCase=\{onOpenCase\}/);
  }
  for (const [detail, file] of [['ExperimentCaseDetail', 'ExperimentCaseDetail'], ['BenchmarkExperimentCaseDetail', 'HarborExperimentCaseDetail']]) {
    assert.match(workspace, new RegExp('<' + detail + '[^>]*onBack=\\{closeCase\\}'));
    assert.match(component(file), /<ExperimentBackButton[^>]*onBack=\{onBack\}/);
  }
  assert.match(component('ExperimentReportPresentation'), /onClick=\{onBack\}/);
  assert.doesNotMatch(component('HarborExperimentReport'), /^\s*replaceCasePageUrl\(/m);
  assert.match(component('ExperimentReportPresentation'), /<Link href=\{experimentCaseHref\(/);
});
