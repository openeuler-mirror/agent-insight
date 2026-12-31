import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import { presetEvidenceMarkdown } from '../../../../../apps/web/src/lib/modules/evaluation/preset-scoring-evidence';
import { teamPointLink, scoringPointEvidence, scoringPoints, scoringSummary, supplementaryScoringEvidence } from '../../../../../apps/web/src/lib/modules/evaluation/evaluation-scoring-evidence';

test('scoring details retain explicit deductions without calculating missing ones', () => {
  const points = scoringPoints({ points: [
    { label: 'workflow', score: 6, maxScore: 10, deduction: 3, justification: 'Missing step', suggestion: 'Add check' },
    { label: 'reference', score: 7 },
    { label: '' },
  ] });
  deepEqual(points, [
    { label: 'workflow', score: 6, maximum: 10, deduction: 3, justification: 'Missing step', suggestion: 'Add check' },
    { label: 'reference', score: 7 },
  ]);
});

test('point disclosure previews the evidence and keeps the optional Skill suggestion with it', () => {
  const [point] = scoringPoints({ points: [{ label: 'The order shipped', score: 100,
    evidence: { md: '**Shipping status matches.**\n- Checked the order.' }, suggestion: 'Read the order first.' }] });
  deepEqual(scoringPointEvidence(point, '；'), { prose: '**Shipping status matches.**\n- Checked the order.',
    formatted: '', preview: 'Shipping status matches.；Checked the order.', suggestion: 'Read the order first.' });
  deepEqual(scoringPointEvidence({ label: 'old', justification: 'Only a reason' }, '; '),
    { prose: 'Only a reason', preview: 'Only a reason', formatted: '', suggestion: '' });
  deepEqual(scoringPointEvidence({ label: 'old', evidence: { json: { matches: 2 } } }, '; '),
    { prose: '', formatted: JSON.stringify({ matches: 2 }, null, 2), preview: '{ matches }', suggestion: '' });
  deepEqual(scoringPointEvidence({ label: 'old', suggestion: '  Check status  ' }, '; '),
    { prose: '', preview: '', formatted: '', suggestion: 'Check status' });
});

test('Exact Match alternatives show match evidence without creating per-alternative scores', () => {
  const points = scoringPoints({ metric: 'Exact Match', normalizedOutput: 'done', candidates: [
    { raw: 'closed', normalized: 'closed', matched: false },
    { raw: 'done', normalized: 'done', matched: true },
  ] });
  equal(points.length, 1);
  equal(points[0].status, 'covered');
  equal(points[0].score, 100);
  equal((points[0].evidence as { candidates: unknown[] }).candidates.length, 2);
  equal(scoringPoints({ score: 12 }).length, 0);
});

test('ROUGE percentages and Entity F1 numerics use the scales emitted by their graders', () => {
  const rouge = scoringPoints({ metric: 'ROUGE', rougeL: { f1: 0.85714, lcsLength: 8 } });
  deepEqual(rouge.map(({ label, score, maximum }) => [label, score, maximum]), [['ROUGE-L', 85.7, 100]]);
  const entities = scoringPoints({ metric: 'Entity F1', precision: 85, recall: 50, f1: 62.96,
    falsePositives: ['extra'], falseNegatives: ['missing'] });
  deepEqual(entities.map(({ labelKey, score, evidence }) => [labelKey, score, evidence]), [
    ['precision', 85, ['extra']], ['recall', 50, ['missing']], ['f1', 62.96, undefined],
  ]);
});

test('card evidence omits repeated summaries, displayed points, and evaluator metadata', () => {
  const evidence = {
    summary: 'The script passed.', reason: 'The script\n passed.', evaluatorName: 'Shipping', evaluatorCategory: 'res',
    verdict: 'pass', attempts: 1, points: [{ label: 'Attachment and script', score: 100, justification: 'Read the rules.' }],
  };
  deepEqual(supplementaryScoringEvidence(evidence, scoringSummary(evidence)), {
    markdown: [], data: undefined, retryAttempts: undefined,
  });
  equal(scoringPoints(evidence)[0].justification, 'Read the rules.');
  deepEqual(supplementaryScoringEvidence(evidence).markdown, ['The script\n passed.']);
});

test('card evidence retains longer explanations, structured evidence, and retries', () => {
  const evidence = { md: 'Passed checks.\n\n**Trace:** verified the recorded answer.', json: { anchor: 'span-1' }, attempts: 2 };
  equal(scoringSummary(evidence), 'Passed checks.');
  deepEqual(supplementaryScoringEvidence(evidence, scoringSummary(evidence)), {
    markdown: [evidence.md], data: { anchor: 'span-1' }, retryAttempts: 2,
  });
  const longReason = { reason: 'a'.repeat(250) };
  deepEqual(supplementaryScoringEvidence(longReason, scoringSummary(longReason)).markdown, [longReason.reason]);
});

test('legacy task completion reasons are readable while a short reason is displayed only once', () => {
  const saved = { reasonText: 'The recorded output matches the reference.' };
  equal(scoringSummary(saved), saved.reasonText);
  deepEqual(supplementaryScoringEvidence(saved, scoringSummary(saved)).markdown, []);
  equal(supplementaryScoringEvidence(saved, scoringSummary(saved)).data, undefined);
});

test('legacy fractional exact match retains the same percentage as its total', () => {
  const old = { metric: 'Exact Match', config: { multiCandidateScoring: 'fraction' },
    candidates: [{ matched: true }, { matched: false }] };
  const [point] = scoringPoints(old);
  equal(point.score, 50);
  equal(point.status, 'partial');
});

test('text metric evidence describes stored facts at card and point level without exposing the JSON envelope', () => {
  const t = createTranslator('zh');
  const show = (id: string, json: Record<string, unknown>) => scoringPointEvidence({ evidence: { json } }, '；', { id, t });
  const exact = show('preset-text-exact-match', { rawOutput: 'DONE', normalizedOutput: 'done',
    candidates: [{ raw: 'done', matched: true }, { raw: 'other', matched: false }], config: { multiCandidateScoring: 'fraction' } });
  equal(exact.preview, '原始输出："DONE"；标准化后："done"；参考答案："done"、"other"；匹配结果：命中第 1 个候选（共 2 个）；生效配置：按候选命中比例计分');
  equal(exact.formatted, '');
  equal(show('preset-text-rouge', { overlapCount: 2, generatedNgramCount: 4, referenceNgramCount: 2,
    precision: 0.5, recall: 1, f1: 0.667 }).prose,
    '重叠 n-gram（连续词组）2 个（生成侧 4 个、参考侧 2 个）\n精确率 50%，召回率 100%，F1（精确率与召回率的调和平均）66.7%');
  equal(show('preset-text-entity-f1', { truePositiveCount: 2, predictedCount: 3 }).prose, '共提取 3 个实体，其中 2 个与标准实体匹配');
  equal(show('preset-text-entity-f1', { parseError: 'invalid' }).prose, '输出无法解析为实体列表，记 0 分：invalid');
  equal(presetEvidenceMarkdown('preset-text-entity-f1', { referenceCount: 3, truePositiveCount: 2 }, createTranslator('en')),
    'Of 3 reference entities, 2 were extracted');
  const card = { metric: 'ROUGE', tokenizer: 'Intl.Segmenter', points: [{ label: 'ROUGE-L' }] };
  deepEqual(supplementaryScoringEvidence(card, undefined, 'preset-text-rouge').data, { metric: 'ROUGE', tokenizer: 'Intl.Segmenter' });
});

test('specialized evidence keeps dimensions, issue locations and suggestions in the disclosure for each registered preset', () => {
  const t = createTranslator('zh');
  for (const id of ['preset-depth-result', 'preset-agent-tool-utilization', 'preset-agent-tool-selection',
    'preset-agent-step-efficiency', 'preset-agent-process-quality']) {
    const json = { dimensions: [{ key: 'goal_alignment', verdict: 'partial', score: 50, reason: 'A' }],
      issues: [{ code: 'invalid_argument', stepIndex: 4, reason: 'B' }], suggestions: ['C'] };
    const point = { evidence: { json } };
    const rendered = scoringPointEvidence(point, '；', { id, t });
    equal(rendered.prose, '维度判断：\n- **目标对齐 · 部分达成 / 50 分**：A\n发现的问题：\n- **参数不符合约束 · step-4**：B\n改进建议：\n- C');
    equal(rendered.formatted, '');
    equal(supplementaryScoringEvidence({ json, points: [{ label: 'A', ...point }] }, undefined, id, t).data, undefined);
    deepEqual(supplementaryScoringEvidence({ json }, undefined, id, t).data, json);
  }
  const parsed = supplementaryScoringEvidence({ json: { reason: 'A' }, points: [{ label: 'A' }],
    executionConfig: { attemptDiagnostics: [{ stage: 'judge', attempt: 1, durationMs: 1250, status: 'success' }] } },
    undefined, 'preset-agent-tool-selection', t);
  deepEqual(parsed.markdown, ['**评估执行记录**\n- 阶段 judge · 第 1 次 · 1.3 秒 · 完成']);
  deepEqual(parsed.data, { reason: 'A' });
  const reviewed = { md: 'Full hallucination review', json: { webSearch: { queries: ['recorded query'] } } };
  deepEqual(supplementaryScoringEvidence(reviewed, 'Short conclusion', 'preset-hallucination-text', t),
    { markdown: [reviewed.md], data: undefined, retryAttempts: undefined });
  equal(scoringSummary({ summary: 'A\n\nB', md: 'C' }), 'A B');
});

test('team points open the exact event on the result trace and distinguish unknown from skipped', () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const [call, pending, skipped] = scoringPoints({ points: [
    { label: 'collector', evidence: { json: { traceId, spanId } }, score: 100 },
    { label: 'auditor', status: 'unknown' }, { label: 'reviewer', status: 'not_applicable' },
  ] });
  equal(teamPointLink(call, traceId), '/trace/' + traceId + '?spanId=' + spanId);
  equal(teamPointLink(call, 'c'.repeat(32)), undefined);
  equal(teamPointLink(pending, traceId), undefined);
  const linked = { traceId: 'd'.repeat(32), spanId, rootTraceId: traceId,
    teamRevision: 'a'.repeat(64), traceRevision: 'b'.repeat(64) };
  const child = { ...call, evidence: { json: linked } };
  equal(teamPointLink(child, traceId), '/trace/' + linked.traceId + '?spanId=' + spanId);
  equal(teamPointLink(child, 'c'.repeat(32)), undefined);
  equal(teamPointLink({ ...call, evidence: { json: { ...linked, teamRevision: '' } } }, traceId), undefined);
  equal(pending.teamState, 'unknown');
  equal(skipped.teamState, 'not_applicable');
  for (const language of ['zh', 'en'] as const) {
    const detail = scoringPointEvidence({ evidence: { json: { resolution: 'ambiguous_execution', matchedExecutions: 2 } } },
      ' · ', { id: 'preset-team-checks', t: createTranslator(language) });
    equal(detail.prose.includes(language === 'zh' ? '2 次独立执行' : '2 executions'), true);
    equal(detail.formatted.includes('ambiguous_execution'), true);
    const message = createTranslator(language)('team.snapshotConfirm', { revision: 'abc123' });
    equal(message.includes('abc123'), true);
    equal(message.includes('{'), false);
  }
});
