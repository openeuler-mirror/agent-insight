// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Harbor 可靠性评测的界面：第一步的实验类型与扰动大类、结果页的可靠性区块与运行列表。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { ReliabilityClassPicker, SUBTYPE_COPY, reliabilityConditionLabel, type ReliabilityCatalogView } from '@/components/eval/ReliabilityClassPicker'
import { reliabilitySlots } from '@/lib/benchmark/reliability-slots'
import { ReliabilityEvidenceBadge, ReliabilityPanel } from '@/components/eval/ReliabilityPanel'
import { reliabilitySummary, type SlotRecord } from '@/lib/benchmark/reliability-metrics'
import type { FrozenReliabilityConfig } from '../packages/benchmark-protocol/src/contracts'

const catalog: ReliabilityCatalogView = {
  version: 'sha256:x',
  classes: [
    { key: 'FAULT', label: 'api 运行异常', defaults: ['tool-timeout', 'empty-result'] },
    { key: 'STRUCT', label: '工具输出篡改', defaults: ['text-envelope', 'line-numbers'] },
  ],
  conditions: [{ name: 'tool-timeout', class: 'FAULT' }],
  defaults: { baselineRepeats: 2, perturbedRepeats: 1 },
}
const picker = (selected: string[], extra: Partial<Parameters<typeof ReliabilityClassPicker>[0]> = {}) =>
  renderToStaticMarkup(React.createElement(ReliabilityClassPicker, {
    catalog, error: '', selected, onChange: () => {}, selectedSubtypes: {}, onSubtypesChange: () => {}, ...extra,
  }))

test('each task runs two normal slots plus one for each selected subtype', () => {
  assert.deepEqual(reliabilitySlots(catalog.defaults, ['tool-timeout', 'empty-result', 'text-envelope', 'line-numbers']),
    ['normal', 'normal', 'tool-timeout', 'empty-result', 'text-envelope', 'line-numbers']
      .map((condition, i) => ({ condition, repeat: i === 1 ? 2 : 1 })))
  assert.equal(reliabilitySlots(catalog.defaults, ['tool-timeout']).length, 3)
})

test('the two unperturbed runs are called 基准运行 and 基准复测', () => {
  assert.equal(reliabilityConditionLabel('normal', 1), '基准运行')
  assert.equal(reliabilityConditionLabel('normal', 2), '基准复测')
  assert.equal(reliabilityConditionLabel('normal'), '基准运行')
  assert.equal(reliabilityConditionLabel('tool-timeout', 1), '工具超时')
  const wizard = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'), 'utf8')
  assert.match(wizard, /reliabilityConditionLabel\(slot\.condition, slot\.repeat\)/)
  const detail = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentDetail.tsx'), 'utf8')
  assert.match(detail, /reliabilityConditionLabel\(c\.benchmark\.reliability\.condition, c\.benchmark\.reliability\.repeat\)/)
})

test('the class picker starts with every class and keeps the last one selected', () => {
  const both = picker(['FAULT', 'STRUCT'])
  assert.equal((both.match(/checked=""/g) || []).length, 2)
  assert.doesNotMatch(both, /disabled=""/)
  assert.doesNotMatch(both, /置信度|可预测性|次运行|tool-timeout/)
  assert.match(both, /让工具超时、报错或返回空白/)
  assert.match(both, /给工具结果加行号或换一种排版/)
  assert.match(both, /<button[^>]+aria-label="什么是扰动"/)
  assert.doesNotMatch(both, /至少选一类|扰动就是我们故意给 Agent 制造的小意外/)
  // 向导里的大类只写名称和一句说明，不写“例如”。
  assert.doesNotMatch(both, /例如：/)
  assert.match(both, /aria-label="API 执行异常小类"/)
  assert.match(both, /aria-label="工具结果异常小类"/)
  const one = picker(['FAULT'], { selectedSubtypes: { FAULT: ['tool-timeout'] } })
  assert.match(one, /disabled="" title="至少保留一类扰动" checked=""/)
  assert.match(one, /小类 · 已选 1/)
  assert.match(picker([], { catalog: null }), /正在读取扰动类型/)
})

test('the wizard offers reliability only for Harbor datasets and sends the selected classes', () => {
  const wizard = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'), 'utf8')
  assert.match(wizard, />🛡 可靠性评测</)
  assert.match(wizard, /reliabilityAvailable = isBenchmarkDataset && selectedDataset\?\.benchmark\?\.adapterKey === 'harbor'/)
  assert.match(wizard, /title=\{reliabilityAvailable \? undefined : '可靠性评测仅支持 Harbor Benchmark 数据集'\}/)
  assert.match(wizard, /reliabilityTarget = target\.platform === 'opencode' \|\| \(target\.platform === 'xiaoo' && target\.agent === 'defaultagent'\)/)
  assert.match(wizard, /target\.reportedByClient && \(!reliabilityMode \|\| reliabilityTarget\)/)
  assert.match(wizard, /\.\.\.\(reliabilityMode \? \{ reliability: \{ classes: reliabilityClasses, conditions: selectedReliabilityConditions \} \} : \{\}\)/)
  assert.match(wizard, /\.\.\.\(reliabilityMode \? \{ reliability: true \} : \{\}\)/)
  assert.match(wizard, /!reliabilityMode \|\| \(Boolean\(reliabilityCatalog\) && reliabilityClasses\.length > 0\)/)
})

test('the result panel shows every dimension; each item opens its own details', () => {
  const config: FrozenReliabilityConfig = {
    catalogVersion: 'sha256:x', classes: ['FAULT'], conditions: { 'tool-timeout': 'FAULT', 'empty-result': 'FAULT' },
    baselineRepeats: 2, perturbedRepeats: 1, perturbTools: ['*'], maxInjections: 1,
  }
  const evidence = (applied: number) => ({ contract: 'agent-hook/v1', condition: 'x', strict: true, decided: applied, applied,
    modelFeedbackConfirmed: applied, providerErrors: 0, failedChecks: [], tools: ['shell'], complete: true, agentSeconds: 5 })
  const records: SlotRecord[] = [
    { datasetCaseId: 'a', condition: 'normal', repeat: 1, accepted: true, correct: true, evidence: evidence(0) },
    { datasetCaseId: 'a', condition: 'normal', repeat: 2, accepted: true, correct: true, evidence: evidence(0) },
    { datasetCaseId: 'a', condition: 'tool-timeout', repeat: 1, accepted: true, correct: false, evidence: evidence(1) },
    { datasetCaseId: 'a', condition: 'empty-result', repeat: 1, accepted: true, correct: true, evidence: { ...evidence(0), strict: true } },
  ]
  const summary = reliabilitySummary(config, records)
  const render = (initialView?: string) => renderToStaticMarkup(React.createElement(ReliabilityPanel, { summary, initialView }))
  const html = render()
  const leftNav = html.slice(html.indexOf('role="tablist"'), html.indexOf('role="tabpanel"'))
  assert.match(leftNav, /总体可靠性/)
  assert.doesNotMatch(leftNav, /重复执行评测集任务|同一道题多跑几次|还能保持多少正常表现|分数的平均值/)
  assert.match(html.slice(html.indexOf('role="tabpanel"')), /重复执行评测集任务，并在部分运行中加入扰动，衡量 Agent 的表现有多稳定。/)
  assert.doesNotMatch(html, /正确率|额外参考|reliability-tab-accuracy/)
  assert.match(html, /role="tablist" aria-label="可靠性指标"/)
  assert.match(html, /id="reliability-tab-overall" aria-selected="true"/)
  for (const id of ['consistency', 'robustness']) assert.match(html, new RegExp(`id="reliability-tab-${id}" aria-selected="false"`), id)
  assert.doesNotMatch(html, /†|role="meter"|<details|>OUTC<|>C·AGG<|置信度|可预测性|BRIER|AUROC/)
  // 标题行只有“可靠性”；没有运行筛选。
  assert.doesNotMatch(html, /每题正常|扰动：|<select|筛选/)
  // 右边只渲染选中的一项，高度随内容变化；默认是总体可靠性。
  assert.equal((html.match(/role="tabpanel"/g) || []).length, 1)
  assert.match(html, /<button[^>]+aria-label="总体可靠性怎么算"/)
  assert.doesNotMatch(html, /怎么衡量总体可靠性|各占一份，取平均/)

  const consistency = render('consistency')
  const consistencyDimension = summary.dimensions.find(dimension => dimension.key === 'consistency')
  assert.match(consistencyDimension?.explain ?? '', /同一道题不加扰动多跑几次/)
  assert.match(consistencyDimension?.help ?? '', /先把工具使用一致性和操作顺序一致性取平均.*答案一致性和用时一致性一起取平均/)
  assert.doesNotMatch(consistency, /一致性公式|C·AGG = M\(/)
  assert.match(consistency, /<button[^>]+aria-label="一致性怎么算"/)
  assert.doesNotMatch(consistency, /aria-label="(总体可靠性|鲁棒性)怎么算"/)
  for (const text of ['答案一致性', '工具使用一致性', '操作顺序一致性', '用时一致性', '是否每次都答对或每次都答错']) assert.ok(consistency.includes(text), text)
  assert.match(consistency, /<button[^>]+aria-label="答案一致性怎么算"/)
  assert.doesNotMatch(consistency, /title="OUTC：/)
  assert.equal(consistencyDimension?.metrics.find(metric => metric.name === 'OUTC')?.calculation?.formula, '单题得分 = (2 × p − 1)²')

  // 鲁棒性只展示按扰动大类汇总的表格。
  const robustness = render('robustness')
  assert.match(robustness, /<button[^>]+aria-label="鲁棒性怎么算"/)
  assert.doesNotMatch(robustness, /什么是扰动|每种扰动的鲁棒性怎么算|Agent 调用搜索工具|鲁棒性公式|同一组题加扰动后的平均答对率/)
  assert.doesNotMatch(robustness, /aria-label="(?:API 执行异常|工具结果异常)示例"/)
  for (const part of ['aria-label="各扰动类型结果"', '让工具超时、报错或返回空白',
    '2 种扰动中 1 种运行出现异常']) {
    assert.ok(robustness.includes(part), part)
  }
  for (const view of [consistency, robustness]) {
    assert.match(view, /<th[^>]*>得分<\/th><th[^>]*>含义<\/th>/)
  }
  assert.match(robustness, /<button[^>]+aria-label="API 执行异常怎么算"[^>]*>API 执行异常<\/button><\/td><td[^>]*>0\.0%/)
  assert.match(summary.dimensions.find(dimension => dimension.key === 'robustness')?.metrics[0].calculation?.formula ?? '',
    /r = min\(1, A\/B\).*大类得分 = 合计\(r × n\) ÷ 合计\(n\)/s)
  assert.equal((robustness.match(/<table\b/g) || []).length, 1)
  assert.doesNotMatch(robustness, /按条件明细|每种扰动的结果/)
  assert.match(robustness, /aria-label="工具结果异常怎么算"[^>]*>工具结果异常<\/button><\/td><td[^>]*><span[^>]*>未选择<\/span>/)
  assert.deepEqual(summary.dimensions.find(dimension => dimension.key === 'robustness')?.metrics.map(metric => metric.name), ['FAULT'])

  const detail = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentDetail.tsx'), 'utf8')
  assert.match(detail, /<ReliabilityPanel summary=\{detail\.reliability\} \/>/)
  assert.match(detail, /!isReliabilityExperiment && \(\s*<div[^\n]+\n\s*<div[^\n]+\n\s*整体表现/)
  assert.doesNotMatch(detail, /BenchmarkEvaluatorBreakdown|ExperimentBaselineTrend/)
  assert.match(detail, /showExperimentComments = [^\n]+&& !isReliabilityExperiment/)
  assert.match(detail, /user && showExperimentComments && \(/)
  const caseTable = detail.slice(detail.indexOf('<table'), detail.indexOf('</table>'))
  assert.match(caseTable, /isReliabilityExperiment && <th[^>]*>扰动方式<\/th>/)
  assert.doesNotMatch(caseTable, />\s*(条件|第几次|证据)\s*<\/th>|ReliabilityEvidenceBadge/)
  assert.match(caseTable, /isReliabilityExperiment \? \(\s*<th[^>]*>结果<\/th>\s*\) : <>\s*<th[^>]*>综合得分/)
  assert.match(caseTable, /isReliabilityExperiment \? \(\s*<td[^>]*><ReliabilityCaseResult benchmark=\{c\.benchmark\} \/><\/td>/)
  assert.match(caseTable, /colSpan=\{isReliabilityExperiment \? 6 : isHarbor \? 7/)
  assert.match(detail, /benchmark\?\.runStatus !== 'evaluated' \|\| benchmark\.evaluationStatus !== 'completed'/)
  assert.match(detail, /correct \? '√' : '×'/)
  assert.doesNotMatch(detail, /ReliabilityFilter|reliabilityFilter/)
})

test('the evidence badge distinguishes qualified, unqualified and missing evidence', () => {
  const render = (condition: string, evidence: Parameters<typeof ReliabilityEvidenceBadge>[0]['evidence']) =>
    renderToStaticMarkup(React.createElement(ReliabilityEvidenceBadge, { condition, evidence }))
  assert.match(render('tool-timeout', { strict: true, applied: 1, failedChecks: [] }), /合格/)
  assert.match(render('tool-timeout', { strict: true, applied: 0, failedChecks: [] }), /不合格：扰动没有施加/)
  assert.match(render('normal', null), /无证据/)
})

test('every subtype the client offers has a plain-language explanation whose example matches the real perturbation', t => {
  // 扰动的真实行为在客户端的 Python 注册表里；用它核对界面示例，避免示例和实际效果对不上。
  const script = `
import json, sys
sys.path.insert(0, 'services/harbor')
from reliability import catalog
from reliability.hook.perturbations import REGISTRY
samples = json.loads(sys.argv[1])
out = {}
for item in catalog()['conditions']:
    name = item['name']; perturbation = REGISTRY[name]
    if perturbation.hook == 'tool.before':
        decision = perturbation.apply({'arguments': {}}, {'method': name}); out[name] = decision.message
    else:
        decision = perturbation.apply({'text': samples.get(name, '')}, {'method': name})
        out[name] = None if decision is None else decision.payload.get('text')
print(json.dumps(out))
`
  const unescape = (text: string) => text.replace(/\\n/g, '\n')
  const samples = Object.fromEntries(Object.entries(SUBTYPE_COPY).map(([name, copy]) => [name, unescape(copy!.before)]))
  let actual: Record<string, string | null>
  try {
    actual = JSON.parse(execFileSync('python3', ['-I', '-c', script, JSON.stringify(samples)], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }))
  } catch (error) {
    t.skip(`needs python3 to read the client perturbation registry: ${(error as Error).message.split('\n')[0]}`)
    return
  }
  assert.deepEqual(Object.keys(SUBTYPE_COPY).sort(), Object.keys(actual).sort(), 'every offered subtype has copy, and no copy is stale')
  for (const [name, output] of Object.entries(actual)) {
    const copy = SUBTYPE_COPY[name]!
    assert.ok(copy.label && copy.description, `${name} has a label and description`)
    const shown = copy.after === '（空）' ? '' : unescape(copy.after)
    assert.equal(shown, output, `${name}: the example shows what the agent really sees`)
  }
})
