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
import { ReliabilityEvidenceBadge, ReliabilityFilterBar, ReliabilityPanel } from '@/components/eval/ReliabilityPanel'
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
  // 小白第一次看到“扰动”时就有白话定义，每个大类附一个具体例子。
  assert.ok(both.includes('扰动就是我们故意给 Agent 制造的小意外'))
  assert.match(both, /例如：Agent 调用搜索工具/)
  assert.match(both, /例如：工具读到的文件内容 foo 变成了/)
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
  assert.match(wizard, /target\.reportedByClient && \(!reliabilityMode \|\| target\.platform === 'opencode'\)/)
  assert.match(wizard, /\.\.\.\(reliabilityMode \? \{ reliability: \{ classes: reliabilityClasses, conditions: selectedReliabilityConditions \} \} : \{\}\)/)
  assert.match(wizard, /\.\.\.\(reliabilityMode \? \{ reliability: true \} : \{\}\)/)
  assert.match(wizard, /!reliabilityMode \|\| \(Boolean\(reliabilityCatalog\) && reliabilityClasses\.length > 0\)/)
})

test('the result panel shows every dimension and filters runs by condition', () => {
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
  const filters: unknown[] = []
  const html = renderToStaticMarkup(React.createElement(ReliabilityPanel, {
    summary: reliabilitySummary(config, records), filter: {}, onFilter: (next: unknown) => filters.push(next),
  }))
  for (const label of ['总体可靠性', '一致性', '鲁棒性', '正确率', 'OUTC', 'TRAJ_D', 'TRAJ_S', 'RES', 'FAULT']) {
    assert.match(html, new RegExp(label.replace(/[·()]/g, '.')), label)
  }
  assert.doesNotMatch(html, /置信度|可预测性|BRIER|AUROC/)
  assert.match(html, /扰动没有施加 1/)
  // 每个数和每项指标都有一直显示的通俗说明；指标代号只在悬浮提示里，界面不放进度条和 † 符号。
  for (const text of ['一致性和鲁棒性的平均分', '同一道题多跑几次', '答案稳定性', '用时稳定性', '遇到「API 执行异常」',
    '是否每次都答对或每次都答错', '保持率 = 扰动后正确率', '计入次数 = ']) {
    assert.ok(html.includes(text), text)
  }
  assert.doesNotMatch(html, /†|role="meter"|<details/)
  // 标题行只有“可靠性”，不再列扰动类型和重复次数。
  assert.doesNotMatch(html, /每题正常|扰动：/)
  assert.doesNotMatch(html, />OUTC<|>C·AGG</)
  // 指标卡片按注册表生成：只有选中的 FAULT，没有写死的 STRUCT 卡片。
  assert.doesNotMatch(html, />STRUCT</)
  // 运行筛选放在 Case 明细标题栏，不在可靠性区块里。
  assert.doesNotMatch(html, /<select|筛选下方运行/)
  const bar = renderToStaticMarkup(React.createElement(ReliabilityFilterBar, {
    summary: reliabilitySummary(config, records), filter: {}, onFilter: () => {},
  }))
  assert.match(bar, /aria-label="按条件筛选"/)
  assert.match(bar, /aria-label="按大类筛选"/)
  assert.match(bar, />基准运行</)
  const detail = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentDetail.tsx'), 'utf8')
  assert.match(detail, /Case 明细<\/span>\s*\{detail\.reliability && \(\s*<ReliabilityFilterBar/)
  // 左边是总体可靠性与各维度、正确率的选项；右边默认显示总体可靠性的详情，其余详情在隐藏的面板里，点击左边切换。
  assert.match(html, /role="tablist" aria-label="可靠性指标"/)
  assert.match(html, /id="reliability-tab-overall" aria-selected="true"/)
  for (const id of ['consistency', 'robustness', 'accuracy']) assert.match(html, new RegExp(`id="reliability-tab-${id}" aria-selected="false"`), id)
  const view = (id: string) => html.match(new RegExp(`<div role="tabpanel" id="reliability-view-${id}"[^>]*>([\\s\\S]*?)(?=<div role="tabpanel"|$)`))
  assert.match(view('overall')![0], /aria-hidden="false"/)
  assert.ok(view('overall')![1].includes('怎么算'), '总体可靠性说明计算方式')
  const robustness = view('robustness')!
  assert.match(robustness[0], /aria-hidden="true"[^>]*visibility:hidden/)
  for (const part of ['遇到「API 执行异常」', 'aria-label="按条件明细"', '扰动没有施加 1', 'aria-label="什么是扰动"', '扰动就是我们故意给 Agent 制造的小意外', '例如：Agent 调用搜索工具']) {
    assert.ok(robustness[1].includes(part), part)
  }
  assert.ok(!robustness[1].includes('工具结果异常：'), '只介绍本次选中的扰动大类')
  assert.ok(view('consistency')![1].includes('答案稳定性'), '一致性详情列出指标')
  assert.ok(view('accuracy')![1].includes('aria-label="各条件正确率"'), '正确率详情按条件列出')
  assert.ok(!view('overall')![1].includes('按条件明细'), '按条件明细不在默认视图')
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
