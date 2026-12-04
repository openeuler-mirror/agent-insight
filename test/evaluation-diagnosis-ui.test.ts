import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DiagnosisOptimizationCard } from '../src/components/diagnosis/DiagnosisOptimizationCard';

import {
  defaultDiagnosisResultIds,
  type DiagnosisResultOption,
} from '../src/components/diagnosis/CaseDiagnosisInput';

function result(
  id: string,
  status: string,
  verdict: DiagnosisResultOption['verdict'],
): DiagnosisResultOption {
  return {
    id,
    evaluatorId: `evaluator-${id}`,
    name: id,
    status,
    verdict,
    score: null,
    summary: null,
  };
}

test('diagnosis defaults to completed results that did not fully pass', () => {
  assert.deepEqual(defaultDiagnosisResultIds([
    result('pass', 'done', 'pass'),
    result('warn', 'done', 'warn'),
    result('fail', 'done', 'fail'),
    result('running', 'running', 'fail'),
    result('evaluation-failed', 'failed', 'fail'),
    result('unscored', 'done', null),
  ]), ['warn', 'fail']);
});

test('current diagnosis optimization keeps the recorded Skill baseline and blocks unknown versions', () => {
  const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: 'fixture' };
  const findings = [{ id: '2:plan.req_omission', severity: 'high' as const, summary: '遗漏后续分页', evidence: '原始规划只处理第一页', correctionGuidance: '检查全部分页' }];
  const render = (version: number | null) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router },
    createElement(DiagnosisOptimizationCard, { runId: 'run', skills: [{ name: 'export-skill', version, contentHash: 'a'.repeat(64), files: { 'SKILL.md': 'Process every page.' } }], findings, eligibility: { '2:plan.req_omission': null }, emptyReason: null, zh: true })));
  const recorded = render(1);
  assert.match(recorded, /生成 Skill 优化计划/);
  assert.match(recorded, /export-skill/);
  assert.match(recorded, /执行时固定/);
  assert.match(recorded, /v1/);
  assert.match(recorded, /1 项可用于优化/);
  assert.doesNotMatch(recorded, /role="combobox"/);
  const missing = render(null);
  assert.match(missing, /执行版本未记录/);
  assert.match(missing, /无法确定优化基线/);
  assert.match(missing, /<button[^>]*disabled=""[^>]*>生成优化计划/);
});
