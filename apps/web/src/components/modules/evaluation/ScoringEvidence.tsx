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

'use client';

import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '@/i18n/provider';
import { usesPresetEvidence } from '@/lib/modules/evaluation/preset-scoring-evidence';
import { teamPointLink, scoringPointEvidence, scoringPoints, supplementaryScoringEvidence } from '@/lib/modules/evaluation/evaluation-scoring-evidence';

const statuses = { covered: 'text-success', partial: 'text-warning', missing: 'text-error' };
const presetStatusChip = {
  covered: 'bg-success-subtle text-success',
  partial: 'bg-warning-subtle text-warning',
  missing: 'bg-background-secondary text-foreground-muted',
};

function EvidenceMarkdown({ children }: { children: string }) {
  return <div className="ai-artifact-markdown min-w-0 wrap-anywhere">
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']}>{children}</ReactMarkdown>
  </div>;
}

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
      return <b key={i}>{p.slice(2, -2)}</b>;
    }
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2) {
      return (
        <code
          key={i}
          style={{
            fontFamily: 'var(--font-mono, monospace)', fontSize: '0.92em',
            background: 'var(--background-secondary)', border: '1px solid var(--border)',
            borderRadius: 4, padding: '0 4px', whiteSpace: 'pre-wrap',
            wordBreak: 'break-all', overflowWrap: 'anywhere',
          }}
        >
          {p.slice(1, -1)}
        </code>
      );
    }
    return p;
  });
}

/** 轻量 Markdown 块级渲染：段落 + - 列表（参考高保真 mdRender，不引第三方库）。 */
function renderMd(md: string): ReactNode {
  const lines = md.split('\n');
  const blocks: ReactNode[] = [];
  let listBuf: string[] = [];
  const flushList = () => {
    if (!listBuf.length) return;
    blocks.push(
      <ul key={`ul-${blocks.length}`} style={{ margin: '4px 0', minWidth: 0, paddingLeft: 17, overflowWrap: 'anywhere' }}>
        {listBuf.map((item, i) => <li key={i}>{renderInline(item)}</li>)}
      </ul>,
    );
    listBuf = [];
  };
  for (const line of lines) {
    if (line.startsWith('- ')) {
      listBuf.push(line.slice(2));
      continue;
    }
    flushList();
    if (line.trim()) {
      blocks.push(<p key={`p-${blocks.length}`} style={{ margin: '3px 0', minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{renderInline(line)}</p>);
    }
  }
  flushList();
  return (
    <div style={{ minWidth: 0, maxWidth: '100%', fontSize: 11.5, lineHeight: 1.65, color: 'var(--foreground-secondary)', overflowWrap: 'anywhere' }}>
      {blocks}
    </div>
  );
}

function EvidenceDisclosure({ detail, preset }: { preset: boolean; detail: ReturnType<typeof scoringPointEvidence> }) {
  const { t, localeTag } = useI18n();
  const separator = localeTag.startsWith('zh') ? '；' : '; ';
  const { prose, formatted, preview, suggestion } = detail;
  const previewText = [
    preview && t('evaluation.scoringPoints.evidencePreview', { text: preview }),
    suggestion && t('evaluation.scoringPoints.suggestionPreview', { text: suggestion.replace(/[*`#]/g, '').replace(/\s+/g, ' ') }),
  ].filter(Boolean).join(separator);
  if (!previewText) return null;
  return <details className="group min-w-0 overflow-hidden rounded-[7px] border border-border bg-background-secondary">
    <summary className="flex cursor-pointer list-none items-center gap-1.5 px-[9px] py-[5px] text-[11px] text-foreground-muted [&::-webkit-details-marker]:hidden">
      <span aria-hidden="true" className="shrink-0 leading-none transition-transform group-open:rotate-90">›</span>
      <span className="min-w-0 truncate">{previewText}</span>
    </summary>
    <div className="space-y-2 border-t border-border bg-card px-2.5 pt-[7px] pb-[9px] text-[11.5px] leading-relaxed text-foreground-secondary [&_.ai-artifact-markdown]:text-[11.5px] [&_.ai-artifact-markdown]:text-foreground-secondary [&_p]:my-[3px]">
      {(prose || formatted) && <div>
        <strong>{t('evaluation.scoringPoints.evidence')}</strong>
        {prose && (preset ? renderMd(prose) : <EvidenceMarkdown>{prose}</EvidenceMarkdown>)}
        {formatted && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all">{formatted}</pre>}
      </div>}
      {suggestion && <div>
        <strong>{t('evaluation.scoringPoints.suggestion')}</strong>
        {preset ? renderMd(suggestion) : <EvidenceMarkdown>{suggestion}</EvidenceMarkdown>}
      </div>}
    </div>
  </details>;
}

export function ScoringEvidence({ evaluatorId, evidence, visibleSummary, traceId, collapsiblePoints = false }: {
  evaluatorId: string;
  evidence?: Record<string, unknown>;
  visibleSummary?: string;
  traceId?: string;
  collapsiblePoints?: boolean;
}) {
  const { t, localeTag } = useI18n();
  const [pointsExpanded, setPointsExpanded] = useState(false);
  if (!evidence) return null;
  const preset = usesPresetEvidence(evaluatorId);
  const points = scoringPoints(evidence);
  const { markdown, data, retryAttempts } = supplementaryScoringEvidence(evidence, visibleSummary, evaluatorId, t);
  const hasSupplement = markdown.length > 0 || data !== undefined;
  if (!points.length && !hasSupplement && !retryAttempts) return null;
  const number = (value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const separator = localeTag.startsWith('zh') ? '；' : '; ';
  const scoreWidth = !preset && points.some(point => point.maximum !== undefined) ? 'w-[110px]' : 'w-[52px]';
  const unmet = points.filter(point => point.status === 'missing' || point.status === 'partial' ||
    point.score !== undefined && (preset ? point.score < 60 : point.status === undefined && point.score < (point.maximum ?? 100) * 0.6)).length;
  return <div className="mt-2 space-y-2">
    {hasSupplement && <EvidenceDisclosure preset={preset} detail={scoringPointEvidence({
      justification: markdown.join('\n\n'), evidence: data,
    }, separator, { id: evaluatorId, t })} />}
    {collapsiblePoints && points.length > 0 && <button type="button" aria-expanded={pointsExpanded}
      className="flex flex-wrap items-center gap-1.5 py-[5px] text-left text-[11.5px] text-foreground-secondary"
      onClick={() => setPointsExpanded(value => !value)}>
      <span aria-hidden="true" className={`inline-block leading-none transition-transform ${pointsExpanded ? 'rotate-90' : ''}`}>›</span>
      {t('evaluation.caseStyle.scorePoints', { count: points.length })}
      {unmet > 0 && <span className="text-warning">({t('evaluation.caseStyle.unmetPointCount', { count: unmet })})</span>}
    </button>}
    {points.length > 0 && (!collapsiblePoints || pointsExpanded) && <div className={collapsiblePoints ? 'overflow-x-auto' : 'overflow-x-auto rounded-md border border-border'}>
      <table className={collapsiblePoints ? 'mt-1! w-full min-w-[560px] table-fixed text-left text-xs' : 'w-full text-left text-xs'}
        aria-label={t('evaluation.scoringPoints.title')}>
        <thead className="bg-background-secondary text-foreground-muted"><tr>
          <th scope="col" className={collapsiblePoints ? 'w-[180px] px-2.5 py-[7px] text-[11px]' : 'p-2'}>{t('evaluation.scoringPoints.item')}</th>
          <th scope="col" className={collapsiblePoints ? `${scoreWidth} px-2.5 py-[7px] text-[11px]` : 'p-2'}>{t('evaluation.scoringPoints.score')}</th>
          <th scope="col" className={collapsiblePoints ? 'px-2.5 py-[7px] text-[11px]' : 'p-2'}>{t('evaluation.scoringPoints.explanation')}</th>
        </tr></thead>
        <tbody>{points.map((point, index) => {
          const teamCheck = evaluatorId === 'preset-team-checks';
          const memberHref = teamCheck ? teamPointLink(point, traceId) : undefined;
          const detail = scoringPointEvidence(point, separator, { id: evaluatorId, t });
          return <tr className="border-t border-border align-top" key={index}>
            <th scope="row" className="max-w-64 bg-transparent! p-2 text-xs! font-medium! text-foreground! whitespace-pre-wrap! wrap-anywhere normal-case! tracking-normal!">
              {point.labelKey ? t('evaluation.scoringPoints.' + point.labelKey) : point.label || t('evaluation.scoringPoints.empty')}
              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                {teamCheck && point.teamState && <span className="text-foreground-muted">
                  {t(point.teamState === 'unknown' ? 'team.waitingEvidence' : 'team.notApplicable')}
                </span>}
                {memberHref && <Link className="break-all text-primary hover:underline" href={memberHref} target="_blank" rel="noopener">
                  {t('team.checkLink')} ↗
                </Link>}
                {point.status && <span className={collapsiblePoints ? `rounded-md px-[7px] py-px text-[10px] ${preset ? presetStatusChip[point.status] : statuses[point.status]}`
                  : statuses[point.status]}>{t('evaluation.scoringPoints.' + point.status)}</span>}
                {point.skillAttributable && <span className="rounded-md bg-primary-subtle px-[7px] py-px text-primary">{t(preset ? 'evaluation.presetEvidence.attributable' : 'evaluation.scoringPoints.skillAttributable')}</span>}
              </div>
            </th>
            <td className="p-2 font-bold tabular-nums">
              {point.score === undefined ? '—' : number(point.score)}
              {!preset && point.maximum !== undefined && ' / ' + number(point.maximum)}
              {point.deduction !== undefined && <p className="text-error">{t('evaluation.scoringPoints.deduction', { score: number(point.deduction) })}</p>}
            </td>
            <td className="min-w-40 space-y-1 p-2 wrap-anywhere">
              <EvidenceDisclosure preset={preset} detail={detail} />
              {!!point.anchors?.length && <ul className="flex flex-wrap items-center gap-1 text-[10.5px] text-foreground-muted">
                <li>{t('evaluation.presetEvidence.relatedSteps')}</li>
                {[...new Set(point.anchors)].map(anchor => <li key={anchor}>
                  {traceId ? <Link className="rounded border border-border bg-background-secondary px-1 font-mono text-foreground-secondary hover:underline"
                    href={'/trace/' + encodeURIComponent(traceId) + (/^[0-9a-f]{16}$/.test(anchor) ? '?spanId=' + anchor : '')}>{anchor}</Link> :
                    <span className="font-mono text-foreground-muted">{anchor}</span>}
                </li>)}
              </ul>}
              {!preset && !detail.preview && !detail.suggestion && !point.anchors?.length && '—'}
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {retryAttempts && <p className="text-xs text-foreground-muted">
      {t('evaluation.caseStyle.evaluationAttempts', { count: retryAttempts })}
    </p>}
  </div>;
}
