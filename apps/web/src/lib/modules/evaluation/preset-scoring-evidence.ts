/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { Translate } from '../../../i18n/messages';

const specialized = new Set(['preset-depth-result', 'preset-agent-tool-utilization', 'preset-agent-tool-selection',
  'preset-agent-step-efficiency', 'preset-agent-process-quality']);
const metrics = new Set(['preset-text-rouge', 'preset-text-exact-match', 'preset-text-entity-f1']);

export function usesPresetEvidence(id: string) {
  return id === 'skill-trigger-analyzer' || (id.startsWith('preset-') && !id.startsWith('preset-ras-'));
}

export function hasDedicatedPointEvidence(id: string) {
  return specialized.has(id) || id === 'preset-agent-trace-quality';
}

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
const rows = (value: unknown): Fields[] => Array.isArray(value) ? value.map(record).filter((item): item is Fields => item !== undefined) : [];
const string = (value: unknown) => ['number', 'string', 'boolean'].includes(typeof value) ? String(value) : '';
const words = (value: unknown) => Array.isArray(value) ? value.map(string).filter(Boolean) : [];
const prefix = 'evaluation.presetEvidence.';

function specializedMarkdown(data: Fields, t: Translate) {
  const label = (value: unknown) => {
    const name = string(value);
    const key = prefix + 'label.' + name;
    const translated = t(key);
    return translated === key ? name : translated;
  };
  const line = (key: string, value: string) => t(prefix + 'field', { label: t(prefix + key), value });
  const lines: string[] = [];
  if (data.unscoredReason) lines.push(string(data.unscoredReason));
  if (data.requiredDepth) lines.push(line('depth', label(data.requiredDepth)));
  if (data.requiredDepthReason) lines.push(line('requirements', string(data.requiredDepthReason)));
  if (data.verdict) lines.push(line('verdict', '**' + label(data.verdict) + '**'));
  if (data.reason) lines.push(line('basis', string(data.reason)));
  const dimensions = rows(data.dimensions);
  if (dimensions.length) lines.push(t(prefix + 'dimensions'));
  for (const dimension of dimensions) {
    const score = typeof dimension.score === 'number' ? t(prefix + 'points', { value: dimension.score }) : '';
    const assessment = [label(dimension.verdict), score].filter(Boolean).join(' / ');
    const title = [label(dimension.key) || t(prefix + 'dimension'), assessment].filter(Boolean).join(' · ');
    lines.push('- ' + t(prefix + 'field', { label: '**' + title + '**', value: string(dimension.reason) || t(prefix + 'unspecified') }));
  }
  const capabilities = rows(data.capabilityClassifications);
  if (capabilities.length) {
    lines.push(t(prefix + 'classification'));
    for (const group of ['required', 'optional', 'irrelevant']) {
      const members = capabilities.filter(item => item.relevance === group);
      lines.push(t(prefix + 'group', { name: t(prefix + group + 'Capabilities'), count: members.length }));
      if (!members.length) lines.push('- ' + t(prefix + 'none'));
      for (const member of members) {
        const called = member.called === true;
        const title = string(member.kind) + ':' + string(member.name) + ' · ' + t(prefix + (called ? 'called' : 'unused'));
        lines.push('- ' + t(prefix + 'field', { label: '**' + title + '**',
          value: string(called ? member.reason : member.idleReason) || string(member.reason) || t(prefix + 'unspecified') }));
      }
    }
  }
  const stats = record(data.statistics);
  if (stats) {
    const values = ['requiredCapabilityCount', 'calledRequiredCapabilityCount', 'requiredCapabilityCoverage', 'callMatchRate',
      'callRestraintRate', 'effectiveRelatedCallCount', 'relatedCapabilityCount', 'calledRelatedCapabilityCount',
      'effectiveCoverage', 'rawCoverage', 'capabilityCallCount', 'repeatedCallCount', 'failedCallCount']
      .flatMap(key => typeof stats[key] === 'number' ? [t(prefix + 'stat.' + key, { count: stats[key] })] : []);
    if (values.length) lines.push(line('statistics', values.join(t(prefix + 'separator'))));
    const unused = rows(stats.unusedCapabilities).map(item => t(prefix + 'unusedEntry', { name: string(item.name), relevance: label(item.relevance) }));
    if (unused.length) lines.push(line('unusedCapabilities', unused.join(t(prefix + 'listSeparator'))));
  }
  const issues = rows(data.issues);
  if (issues.length) lines.push(t(prefix + 'issues'));
  for (const issue of issues) {
    const name = label(issue.code) || label(issue.dimension) || t(prefix + 'issue');
    const location = [string(issue.toolName), typeof issue.stepIndex === 'number' ? 'step-' + issue.stepIndex : '']
      .filter(Boolean).join(t(prefix + 'comma'));
    lines.push('- ' + t(prefix + 'field', { label: '**' + [name, location].filter(Boolean).join(' · ') + '**',
      value: string(issue.reason) || t(prefix + 'unspecified') }));
  }
  const cap = record(data.appliedCap);
  if (cap) lines.push(line('cap', string(cap.summary) || string(cap.reason) || t(prefix + 'points', {value: string(cap.value)})));
  const suggestions = words(data.suggestions);
  if (suggestions.length) lines.push(t(prefix + 'suggestions'), ...suggestions.map(item => '- ' + item));
  return lines.join('\n') || t(prefix + 'emptySpecialized');
}

function metricConfig(data: Fields | undefined, t: Translate) {
  if (!data) return '';
  const parts: string[] = [];
  if (['exact', 'substring', 'fuzzy'].includes(string(data.matchMode))) {
    parts.push(t(prefix + 'config.' + string(data.matchMode), { threshold: string(data.fuzzyThreshold) }));
  }
  if (typeof data.caseSensitive === 'boolean') parts.push(t(prefix + (data.caseSensitive ? 'config.caseSensitive' : 'config.ignoreCase')));
  for (const key of ['punctuationInsensitive', 'whitespaceNormalization', 'widthNormalization']) {
    if (data[key] === true) parts.push(t(prefix + 'config.' + key));
  }
  if (data.multiCandidateScoring === 'fraction' || data.multiCandidateScoring === 'any') {
    parts.push(t(prefix + 'config.' + data.multiCandidateScoring));
  }
  return parts.join(t(prefix + 'separator'));
}

function metricMarkdown(data: Fields, t: Translate) {
  if (data.unscoredReason) return string(data.unscoredReason);
  if (data.parseError) return t(prefix + 'parseError', { error: string(data.parseError) });
  const percentage = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? Math.round((Math.abs(value) <= 1 ? value * 100 : value) * 10) / 10 + '%' : '—';
  const rates = () => t(prefix + 'rates', { precision: percentage(data.precision), recall: percentage(data.recall), f1: percentage(data.f1) });
  const list = t(prefix + 'listSeparator');
  const lines: string[] = [];
  if (data.metric === 'ROUGE') {
    const tokenizer = string(data.tokenizer);
    const kind = ['unicode-char(cjk)', 'Intl.Segmenter', 'fallback'].find(name => tokenizer.includes(name));
    lines.push(t(prefix + 'formula', { value: string(data.formula) || t(prefix + 'defaultFormula') }),
      t(prefix + 'tokenizer', { value: kind ? t(prefix + 'tokenizer.' + kind) : tokenizer || t(prefix + 'defaultTokenizer') }));
    const stats = ['generatedTokenCount', 'referenceTokenCount'].flatMap(key => typeof data[key] === 'number'
      ? [t(prefix + key, { count: data[key] })] : []);
    if (stats.length) lines.push(t(prefix + 'tokenStats', { value: stats.join(t(prefix + 'comma')) }));
  } else if (typeof data.lcsLength === 'number' || typeof data.overlapCount === 'number') {
    const lcs = typeof data.lcsLength === 'number';
    lines.push(t(prefix + (lcs ? 'lcs' : 'overlap'), { count: string(lcs ? data.lcsLength : data.overlapCount),
      generated: string(lcs ? data.generatedTokenCount : data.generatedNgramCount) || 0,
      reference: string(lcs ? data.referenceTokenCount : data.referenceNgramCount) || 0 }), rates());
  } else if (Array.isArray(data.candidates)) {
    const candidates = rows(data.candidates);
    lines.push(t(prefix + 'rawOutput', { value: string(data.rawOutput) }), t(prefix + 'normalized', { value: string(data.normalizedOutput) }));
    if (candidates.length) lines.push(t(prefix + 'answers', { value: candidates.map(item => '"' + string(item.raw) + '"').join(list) }));
    const indices = Array.isArray(data.matchedCandidateIndices) ? data.matchedCandidateIndices.filter(i => typeof i === 'number')
      : candidates.flatMap((item, i) => item.matched === true ? [i] : []);
    lines.push(t(prefix + (indices.length ? 'matchedIndices' : 'noMatch'), {
      indices: indices.map(i => i + 1).join(list), count: typeof data.candidateCount === 'number' ? data.candidateCount : candidates.length }));
  } else if (Array.isArray(data.matched)) {
    lines.push(t(prefix + 'entities', { tp: string(data.truePositiveCount) || 0, fp: string(data.falsePositiveCount) || 0,
      fn: string(data.falseNegativeCount) || 0 }), rates());
    const pairs = rows(data.matched);
    if (pairs.length) lines.push(t(prefix + 'pairs'));
    for (const pair of pairs) lines.push(t(prefix + 'pair', { predicted: string(pair.predicted), reference: string(pair.reference),
      distance: typeof pair.distance === 'number' ? t(prefix + 'distance', { value: pair.distance }) : '' }));
    for (const key of ['falsePositives', 'falseNegatives']) {
      const entities = words(data[key]);
      if (entities.length) lines.push(t(prefix + key, { value: entities.join(list) }));
    }
    const discarded = (typeof data.discardedEmptyPredictions === 'number' ? data.discardedEmptyPredictions : 0)
      + (typeof data.discardedEmptyReferences === 'number' ? data.discardedEmptyReferences : 0);
    if (discarded) lines.push(t(prefix + 'discarded', { count: discarded }));
  } else if (typeof data.truePositiveCount === 'number') {
    for (const key of ['predictedCount', 'referenceCount']) {
      if (typeof data[key] === 'number') return t(prefix + key, { count: data[key], matches: data.truePositiveCount });
    }
  }
  if (Array.isArray(data.candidates) || Array.isArray(data.matched)) {
    const config = metricConfig(record(data.config), t);
    if (config) lines.push(t(prefix + 'activeConfig', { value: config }));
  }
  return lines.join('\n') || t(prefix + 'empty');
}

/** The stored evaluator ID selects the same evidence presentation used by the master case page. */
export function presetEvidenceMarkdown(id: string, value: unknown, t: Translate): string | undefined {
  if (value == null) return;
  if (specialized.has(id)) return specializedMarkdown(record(value) ?? {}, t);
  if (metrics.has(id)) return metricMarkdown(record(value) ?? {}, t);
}
