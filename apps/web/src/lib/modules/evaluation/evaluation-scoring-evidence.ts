import type { Translate } from '../../../i18n/messages';
import { hasDedicatedPointEvidence, presetEvidenceMarkdown, usesPresetEvidence } from './preset-scoring-evidence';

export interface ScoringPoint {
  readonly label: string;
  readonly labelKey?: string;
  readonly score?: number;
  readonly maximum?: number;
  readonly deduction?: number;
  readonly justification?: string;
  readonly suggestion?: string;
  readonly status?: 'covered' | 'partial' | 'missing';
  readonly teamState?: 'unknown' | 'not_applicable';
  readonly skillAttributable?: boolean;
  readonly anchors?: string[];
  readonly evidence?: unknown;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap(item => text(item) ?? []) : [];
}

const compactWhitespace = (value: string) => value.replace(/\s+/gu, ' ').trim();

/** Prepare one result row for the evidence disclosure, including older rows with a separate justification. */
export function scoringPointEvidence(point: Pick<ScoringPoint, 'evidence' | 'justification' | 'suggestion'>, separator: string,
  preset?: { id: string; t: Translate }) {
  const envelope = object(point.evidence);
  const value = envelope && 'json' in envelope ? envelope.json : point.evidence;
  const markdown = text(envelope?.md)?.trim() ?? (preset && object(value) ? presetEvidenceMarkdown(preset.id, value, preset.t) : undefined);
  const plainText = typeof value === 'string' ? value : Array.isArray(value) && value.every(item => typeof item === 'string')
    ? value.join('\n') : undefined;
  const proof = preset?.id === 'preset-team-checks' ? object(value) : undefined;
  const count = number(proof?.matchedExecutions);
  const explanation = preset && proof?.resolution === 'ambiguous_execution' && count && count > 1
    ? preset.t('team.ambiguousExecution', { count })
    : preset && proof?.resolution === 'incomplete_evidence' ? preset.t('team.incompleteEvidence')
    : preset && proof?.resolution === 'task_not_found' ? preset.t('team.taskNotFound') : undefined;
  const paragraphs = [point.justification?.trim(), explanation, markdown ?? plainText?.trim()]
    .filter((item): item is string => Boolean(item));
  const suggestion = point.suggestion?.trim() || '';
  const suggestionOnly = Boolean(preset && suggestion && !paragraphs.length && value == null);
  const prose = suggestionOnly && preset ? '**' + preset.t('evaluation.scoringPoints.suggestion') + '**\n' + suggestion
    : [...new Set(paragraphs)].join('\n\n');
  const data = !markdown && plainText === undefined && value != null ? value : undefined;
  const formatted = data === undefined ? '' : JSON.stringify(data, null, 2);
  const record = object(data);
  const preview = prose ? prose.replace(/[*`#]/g, '').split('\n')
    .map(line => line.trim().replace(/^-\s*/, '')).filter(Boolean).join(separator)
    : record ? '{ ' + Object.keys(record).join(' · ') + ' }' : formatted;
  return { prose, formatted, preview: preview || prose, suggestion: suggestionOnly ? '' : suggestion };
}

export function scoringSummary(evidence: Record<string, unknown> | undefined): string | undefined {
  const value = text(evidence?.summary) ?? text(evidence?.md) ?? text(evidence?.reason) ?? text(evidence?.reasonText);
  if (!value) return;
  const summary = compactWhitespace(text(evidence?.summary) ?? value.trim().split(/\n\s*\n/u, 1)[0]);
  return summary.length > 200 ? summary.slice(0, 199) + '…' : summary;
}

export function supplementaryScoringEvidence(evidence: Record<string, unknown>, visibleSummary?: string, evaluatorId = '', t?: Translate) {
  const { summary, reason, reasonText, md, points, evaluatorName, evaluatorCategory, verdict, attempts, json, executionConfig, ...structured } = evidence;
  const seen = new Set([compactWhitespace(visibleSummary ?? '')]);
  const markdown = [md, reason, reasonText, summary].flatMap(value => {
    const content = text(value);
    if (!content) return [];
    const key = compactWhitespace(content);
    if (seen.has(key)) return [];
    seen.add(key);
    return [content];
  });
  // These diagnostics are also consumed by the native trajectory report. The card presents them through its points.
  if (Array.isArray(points) && Array.isArray(structured.keyActionResults) && structured.scoreAggregation) {
    for (const field of ['keyActionResults', 'dimensionScores', 'scoreAggregation', 'deviationSteps', 'rootCauseStep']) delete structured[field];
  }
  const retryAttempts = typeof attempts === 'number' && Number.isSafeInteger(attempts) && attempts > 1 ? attempts : undefined;
  const diagnostics = object(executionConfig)?.attemptDiagnostics;
  const records = Array.isArray(diagnostics) ? diagnostics.map(object).filter((item): item is Record<string, unknown> => item !== undefined) : [];
  if (hasDedicatedPointEvidence(evaluatorId) && Array.isArray(points) && points.length && !records.length) {
    return { markdown: [], data: undefined, retryAttempts };
  }
  if (records.length && t) {
    const written = text(md);
    if (written && !markdown.includes(written)) markdown.unshift(written);
    const lines = records.map(item => {
      const status = item.status === 'success' ? t('evaluation.presetEvidence.success')
        : [item.errorCode || t('evaluation.presetEvidence.failed'), item.errorMessage,
          t(item.willRetry ? 'evaluation.presetEvidence.retry' : 'evaluation.presetEvidence.noRetry')].filter(Boolean).join(' · ');
      return '- ' + t('evaluation.presetEvidence.attempt', { stage: String(item.stage ?? ''), attempt: String(item.attempt ?? ''),
        seconds: typeof item.durationMs === 'number' ? (item.durationMs / 1000).toFixed(1) : '—', status });
    });
    markdown.push('**' + t('evaluation.presetEvidence.diagnostics') + '**\n' + lines.join('\n'));
  }
  // Master gives the written evidence precedence when a preset also saves machine diagnostics.
  if (usesPresetEvidence(evaluatorId) && text(md)) return { markdown, data: undefined, retryAttempts };
  const hasStructured = Object.keys(structured).length > 0;
  return {
    markdown,
    data: json == null ? (hasStructured ? structured : undefined) : (hasStructured ? { json, ...structured } : json),
    retryAttempts,
  };
}

// A member link must carry the scored root and both frozen revisions.
export function teamPointLink(point: ScoringPoint, traceId?: string) {
  const record = object(object(point.evidence)?.json);
  if (!traceId || !/^[a-f0-9]{32}$/.test(traceId) || typeof record?.traceId !== 'string' ||
      typeof record.spanId !== 'string' || !/^[a-f0-9]{16}$/.test(record.spanId)) return;
  if (record.traceId !== traceId && (record.rootTraceId !== traceId || !/^[a-f0-9]{32}$/.test(record.traceId) ||
      ![record.traceRevision, record.teamRevision].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)))) return;
  return '/trace/' + record.traceId + '?spanId=' + record.spanId;
}

function recordedPoints(entries: unknown[]): ScoringPoint[] {
  return entries.flatMap(entry => {
    const row = object(entry);
    const label = text(row?.label);
    if (!row || !label) return [];
    const score = number(row.score);
    const maximum = number(row.maximum) ?? number(row.maxScore);
    const deduction = number(row.deduction);
    const justification = text(row.justification) ?? text(row.reason) ?? text(row.explanation);
    const suggestion = text(row.suggestion);
    const status = row.status === 'covered' || row.status === 'partial' || row.status === 'missing' ? row.status : undefined;
    const anchors = strings(row.anchors);
    return [{
      label, ...(score !== undefined && { score }), ...(maximum !== undefined && { maximum }),
      ...(deduction !== undefined && { deduction }), ...(justification && { justification }), ...(suggestion && { suggestion }),
      ...(row.status === 'unknown' || row.status === 'not_applicable' ? { teamState: row.status } : {}),
      ...(status && { status }), ...(row.skillAttributable === true && { skillAttributable: true }),
      ...(anchors.length > 0 && { anchors }), ...(row.evidence !== undefined && { evidence: row.evidence }),
    }];
  });
}

export function scoringPoints(raw: unknown): ScoringPoint[] {
  const record = object(raw);
  if (!record) return [];
  if (Array.isArray(record.points)) return recordedPoints(record.points);
  if (record.metric === 'Exact Match' && Array.isArray(record.candidates)) {
    const candidates = record.candidates.map(object).filter(item => typeof item?.matched === 'boolean');
    if (!candidates.length) return [];
    const matches = candidates.filter(item => item?.matched).length;
    const score = number(record.score) ?? (object(record.config)?.multiCandidateScoring === 'fraction'
      ? Math.round(matches / candidates.length * 1000) / 10 : matches > 0 ? 100 : 0);
    return [{ label: '', labelKey: 'exactMatch', score, status: score === 100 ? 'covered' : score > 0 ? 'partial' : 'missing',
      evidence: { ...record, candidates } }];
  }
  if (record.metric === 'ROUGE') {
    return Object.entries({ rouge1: 'ROUGE-1', rouge2: 'ROUGE-2', rougeL: 'ROUGE-L' }).flatMap(([key, label]) => {
      const evidence = object(record[key]);
      const f1 = number(evidence?.f1);
      return f1 === undefined || f1 < 0 || f1 > 1 ? [] : [{
        label, score: Math.round(f1 * 1000) / 10, maximum: 100, evidence: {
          ...evidence, generatedNgramCount: evidence?.generatedNgramCount ?? evidence?.generatedCount,
          referenceNgramCount: evidence?.referenceNgramCount ?? evidence?.referenceCount,
          generatedTokenCount: evidence?.generatedTokenCount ?? evidence?.generatedCount,
          referenceTokenCount: evidence?.referenceTokenCount ?? evidence?.referenceCount,
        },
      }];
    });
  }
  if (record.metric === 'Entity F1') {
    if (typeof record.parseError === 'string') return [{
      label: '', labelKey: 'invalidOutput', status: 'missing', justification: record.parseError,
    }];
    const falsePositives = strings(record.falsePositives);
    const falseNegatives = strings(record.falseNegatives);
    const count = number(record.truePositiveCount);
    const predicted = number(record.predictedCount) ?? (Array.isArray(record.predictedEntities) ? record.predictedEntities.length : undefined);
    const references = number(record.referenceCount) ?? (Array.isArray(record.referenceEntities) ? record.referenceEntities.length : undefined);
    return [
      { labelKey: 'precision', score: number(record.precision), evidence: count !== undefined && predicted !== undefined
        ? { truePositiveCount: count, predictedCount: predicted } : falsePositives },
      { labelKey: 'recall', score: number(record.recall), evidence: count !== undefined && references !== undefined
        ? { truePositiveCount: count, referenceCount: references } : falseNegatives },
      { labelKey: 'f1', score: number(record.f1), ...(Array.isArray(record.matched) && { evidence: record }) },
    ].flatMap(row => row.score === undefined ? [] : [{ ...row, label: '', maximum: 100 }]);
  }
  return [];
}
