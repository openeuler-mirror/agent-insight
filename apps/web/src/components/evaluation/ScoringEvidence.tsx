'use client';

import Link from 'next/link';
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '@/i18n/provider';
import { scoringPoints, supplementaryScoringEvidence } from '@/lib/evaluation-scoring-evidence';

const statuses = { covered: 'text-success', partial: 'text-warning', missing: 'text-error' };

function displayEvidence(value: unknown) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.join('\n');
  if (value && typeof value === 'object' && 'json' in value) return JSON.stringify(value.json, null, 2);
  return value === undefined || value === null ? '' : JSON.stringify(value, null, 2);
}

function EvidenceMarkdown({ children }: { children: string }) {
  return <div className="ai-artifact-markdown min-w-0 wrap-anywhere">
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']}>{children}</ReactMarkdown>
  </div>;
}

export function ScoringEvidence({ evidence, visibleSummary, traceId, collapsiblePoints = false }: {
  evidence?: Record<string, unknown>;
  visibleSummary?: string;
  traceId?: string;
  collapsiblePoints?: boolean;
}) {
  const { t, localeTag } = useI18n();
  const [pointsExpanded, setPointsExpanded] = useState(false);
  if (!evidence) return null;
  const points = scoringPoints(evidence);
  const { markdown, data, retryAttempts } = supplementaryScoringEvidence(evidence, visibleSummary);
  const hasSupplement = markdown.length > 0 || data !== undefined;
  if (!points.length && !hasSupplement && !retryAttempts) return null;
  const number = (value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const title = t('evaluation.experimentCaseDetail.scoringEvidence');
  const unmet = points.filter(point => point.status === 'missing' || point.status === 'partial' ||
    point.status === undefined && point.score !== undefined && point.score < (point.maximum ?? 100) * 0.6).length;
  return <div className="mt-2 space-y-2">
    {collapsiblePoints && points.length > 0 && <button type="button" aria-expanded={pointsExpanded}
      className="flex flex-wrap items-center gap-1.5 py-[5px] text-left text-[11.5px] text-foreground-secondary"
      onClick={() => setPointsExpanded(value => !value)}>
      <span aria-hidden="true" className={`inline-block leading-none transition-transform ${pointsExpanded ? 'rotate-90' : ''}`}>›</span>
      {t('evaluation.caseStyle.scorePoints', { count: points.length })}
      {unmet > 0 && <span className="text-warning">({t('evaluation.caseStyle.unmetPointCount', { count: unmet })})</span>}
    </button>}
    {points.length > 0 && (!collapsiblePoints || pointsExpanded) && <div className="overflow-x-auto rounded-md border border-border">
      <table className={collapsiblePoints ? 'w-full min-w-[560px] table-fixed text-left text-xs' : 'w-full text-left text-xs'}
        aria-label={t('evaluation.scoringPoints.title')}>
        <thead className="bg-background-secondary text-foreground-muted"><tr>
          <th scope="col" className={collapsiblePoints ? 'w-[180px] px-2.5 py-[7px] text-[11px]' : 'p-2'}>{t('evaluation.scoringPoints.item')}</th>
          <th scope="col" className={collapsiblePoints ? 'w-[110px] px-2.5 py-[7px] text-[11px]' : 'p-2'}>{t('evaluation.scoringPoints.score')}</th>
          <th scope="col" className={collapsiblePoints ? 'px-2.5 py-[7px] text-[11px]' : 'p-2'}>{t('evaluation.scoringPoints.explanation')}</th>
        </tr></thead>
        <tbody>{points.map((point, index) => {
          const pointMarkdown = point.evidence && typeof point.evidence === 'object' && 'md' in point.evidence &&
            typeof point.evidence.md === 'string' ? point.evidence.md.trim() : undefined;
          const explanation = pointMarkdown ?? displayEvidence(point.evidence);
          return <tr className="border-t border-border align-top" key={index}>
            <th scope="row" className="max-w-64 bg-transparent! p-2 text-xs! font-medium! text-foreground! whitespace-pre-wrap! wrap-anywhere normal-case! tracking-normal!">
              {point.labelKey ? t('evaluation.scoringPoints.' + point.labelKey) : point.label || t('evaluation.scoringPoints.empty')}
              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                {point.status && <span className={collapsiblePoints ? `rounded-lg bg-background-secondary px-[7px] py-px text-[10.5px] ${statuses[point.status]}`
                  : statuses[point.status]}>{t('evaluation.scoringPoints.' + point.status)}</span>}
                {point.skillAttributable && <span className="text-primary">{t('evaluation.scoringPoints.skillAttributable')}</span>}
              </div>
            </th>
            <td className="p-2 tabular-nums">
              {point.score === undefined ? '—' : number(point.score)}
              {point.maximum !== undefined && ' / ' + number(point.maximum)}
              {point.deduction !== undefined && <p className="text-error">{t('evaluation.scoringPoints.deduction', { score: number(point.deduction) })}</p>}
            </td>
            <td className="min-w-40 space-y-1 p-2 wrap-anywhere">
              {point.justification && <p className="whitespace-pre-wrap">{point.justification}</p>}
              {explanation && <details open={!point.justification && explanation.length < 350}>
                <summary className="cursor-pointer text-foreground-muted">{title}</summary>
                {pointMarkdown ? <EvidenceMarkdown>{pointMarkdown}</EvidenceMarkdown> :
                  <pre className="mt-1 max-h-64 max-w-prose overflow-auto whitespace-pre-wrap break-all">{explanation}</pre>}
              </details>}
              {point.suggestion && <p className="whitespace-pre-wrap">
                <strong>{t('evaluation.scoringPoints.suggestion')}</strong>{' · '}{point.suggestion}
              </p>}
              {!!point.anchors?.length && <ul className="flex flex-wrap gap-2">
                {[...new Set(point.anchors)].map(anchor => <li key={anchor}>
                  {traceId && /^[0-9a-f]{16}$/.test(anchor) ? <Link className="font-mono text-primary hover:underline"
                    href={'/trace/' + encodeURIComponent(traceId) + '?spanId=' + anchor}>{anchor}</Link> :
                    <span className="font-mono text-foreground-muted">{anchor}</span>}
                </li>)}
              </ul>}
              {!point.justification && !explanation && !point.suggestion && !point.anchors?.length && '—'}
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {hasSupplement && <details className="text-xs">
      <summary className="cursor-pointer text-foreground-muted">{title}</summary>
      <div className="mt-2 space-y-2">
        {markdown.map(section => <EvidenceMarkdown key={section}>{section}</EvidenceMarkdown>)}
        {data !== undefined && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(data, null, 2)}</pre>}
      </div>
    </details>}
    {retryAttempts && <p className="text-xs text-foreground-muted">
      {t('evaluation.caseStyle.evaluationAttempts', { count: retryAttempts })}
    </p>}
  </div>;
}
