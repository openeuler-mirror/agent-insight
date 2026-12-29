
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createTranslator, localeTag, parseLocale, resolveLocale } from '../../../../../apps/web/src/i18n/messages';
import { buildFaultPathSteps } from '../../../../../apps/web/src/lib/modules/diagnosis/trace-display/fault-path';

test('retains the old common dictionary and uses the selected language', () => {
  for (const locale of ['zh', 'en']) {
    const source = readFileSync('apps/web/src/i18n/' + locale + '.json', 'utf8');
    const keys = [...source.matchAll(/^\s*"([^"]+)"\s*:/gm)].map(match => match[1]);
    assert.deepEqual(keys, [...new Set(keys)], locale + ' must not overwrite existing translations');
  }
  assert.equal(createTranslator('zh')('common.save'), '保存');
  assert.equal(createTranslator('en')('common.save'), 'Save');
  assert.equal(localeTag('en'), 'en');
  assert.equal(localeTag('zh'), 'zh-CN');
});

test('validates persisted language and prefers the cookie before existing browser preferences', () => {
  assert.equal(parseLocale('fr'), undefined);
  assert.equal(resolveLocale('en', 'zh', 'zh'), 'en');
  assert.equal(resolveLocale(null, 'en', 'zh'), 'en');
  assert.equal(resolveLocale('bad', null, 'en'), 'en');
  assert.equal(resolveLocale(), 'zh');
});

test('translates interpolated copy while retaining zero and empty parameters', () => {
  const t = createTranslator('en');
  assert.equal(t('web.aria.changeLanguage'), 'Language');
  assert.equal(t('web.project.labelled', { id: 0 }), 'Project 0');
  assert.equal(t('web.project.labelled', { id: '' }), 'Project ');
  const zh = createTranslator('zh');
  assert.equal(zh('evaluation.experimentDataset.evaluatorName', { name: 'SWE-bench Verified' }), 'SWE-bench Verified 评估器');
  assert.equal(t('evaluation.experimentDataset.evaluatorName', { name: 'SWE-bench Verified' }), 'SWE-bench Verified Evaluator');
  assert.equal(zh('evaluation.experimentDataset.caseCount', { count: 0 }), '0 道题');
  assert.equal(t('evaluation.experimentDataset.caseCount', { count: 0 }), '0 cases');
  assert.equal(zh('evaluation.datasetParity.emptyType', { type: zh('evaluation.datasetWorkspace.trajectory') }), '暂无「轨迹」类型的评测集。');
  assert.equal(t('evaluation.datasetParity.emptyType', { type: t('evaluation.datasetWorkspace.reliability') }), 'No datasets of type Reliability yet.');
});

test('interpolates review counts and full trace tooltips in both diagnosis languages', () => {
  const zh = createTranslator('zh');
  const en = createTranslator('en');
  assert.equal(zh('diagnosis.skillsVerification.counts', { steps: 1, suggestions: 0 }), '1 个 Skill 步骤 · 0 条建议');
  assert.equal(zh('diagnosis.skillsVerification.progress', { count: 2 }), '核验过程（共 2 段）');
  assert.equal(en('diagnosis.skillsVerification.counts', { steps: 1, suggestions: 0 }), '1 Skill steps · 0 suggestions');
  assert.equal(en('diagnosis.skillsVerification.progress', { count: 2 }), 'Review progress (2 updates)');
  const task = 'invoke_agent build';
  const faults = 'SKILL规则冲突\n自定义故障模式（skill_script_logic_error）\n选择工具错误';
  assert.equal(zh('diagnosis.traceList.taskTooltip', { task }), `任务内容\n${task}`);
  assert.equal(en('diagnosis.traceList.taskTooltip', { task }), `Task\n${task}`);
  assert.equal(zh('diagnosis.traceList.summaryTooltip', { faults }), `故障摘要\n${faults}`);
  assert.equal(en('diagnosis.traceList.summaryTooltip', { faults }), `Summary\n${faults}`);
});

test('interpolates Harbor reliability labels in both languages', () => {
  const zh = createTranslator('zh');
  const en = createTranslator('en');
  assert.equal(zh('evaluation.reliability.runCountSummary', { tasks: 5, slots: 6, total: 30 }), '可靠性评测：5 题 × 6 = 30 次运行');
  assert.equal(en('evaluation.reliability.runCountSummary', { tasks: 5, slots: 6, total: 30 }), 'Reliability: 5 tasks × 6 = 30 runs');
  assert.equal(zh('evaluation.benchmarkExperimentForm.recommendedMinTimeout', { seconds: 900 }), '建议不低于 900 秒（基于题目超时配置）');
  assert.equal(en('evaluation.benchmarkExperimentForm.recommendedMinTimeout', { seconds: 900 }), 'Recommended minimum: 900s (from task timeout settings)');
});

test('Agent labels follow the locale without translating recorded names or configuration examples', () => {
  const zh = createTranslator('zh');
  const en = createTranslator('en');
  assert.equal(zh('evaluation.agentVersions.version'), '智能体版本');
  assert.equal(en('evaluation.agentVersions.version'), 'Agent version');
  assert.equal(zh('evaluation.experimentTraceSource.destination'), '智能体 / 主机');
  assert.equal(en('evaluation.experimentTraceSource.destination'), 'Agent / Host');
  assert.equal(zh('evaluation.flow.allAgents'), '全部智能体');
  assert.equal(en('evaluation.flow.allAgents'), 'All Agents');
  assert.match(zh('platform.clientInstall.autoGenOtherAgent'), /insight\.agent\(\)/);
  const label = (locale: string, agent?: string) => buildFaultPathSteps(
    [{ role: 'user', agent, content: 'Hello' }], locale,
  ).find(step => step.kind === 'agent')?.meta;
  assert.equal(label('zh'), '智能体');
  assert.equal(label('en'), 'Agent');
  assert.equal(label('zh', 'Agent'), 'Agent');
  assert.equal(label('zh', 'build'), 'build');
});

test('the dictionaries carry the same keys and interpolation parameters', async () => {
  const [zh, en] = await Promise.all([
    import('../../../../../apps/web/src/i18n/zh.json').then(module => module.default),
    import('../../../../../apps/web/src/i18n/en.json').then(module => module.default),
  ]);
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const parameters = (message: string) => [...new Set([...message.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]))].sort();
  const english: Record<string, string> = en;
  // Exclude placeholders, product names and literal identifiers in configuration examples.
  const copy = (text: string) => text.replace(/\{\{\w+\}\}|Agent[- ][Ii]nsight|Pi Agent|insight\.agent\(\)|(?:dify|support)-agent/g, '');
  for (const [key, message] of Object.entries(zh)) {
    assert.deepEqual(parameters(message), parameters(english[key]), key);
    assert.doesNotMatch(copy(message), /\b(?:sub[ -]?)?agents?\b/i, key);
    assert.doesNotMatch(copy(english[key]), /智能体|\b(?:agents?|AGENTS?)\b/, key);
  }
});
