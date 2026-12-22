import assert from 'node:assert/strict';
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

test('a legacy evaluation link without a specific Skill goes to the workbench', () => {
  assert.equal(skillEvaluationHref('', undefined, false), '/skill-workbench');
  assert.equal(skillEvaluationHref('', 2, true), '/skill-workbench');
});
