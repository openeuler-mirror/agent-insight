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

import { useI18n } from '@/i18n/provider';

export const experimentSteps = ['design', 'traceSource', 'expectedAnswers', 'evaluators'] as const;
export function CheckMark({ size = 10 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} style={{ width: size, height: size }}>
      <path d="m5 13 4 4L19 7" />
    </svg>
  );
}

export function ExperimentStepper({ currentStep: step, availableThrough: maxVisited, completedThrough, summaries, labels, benchmark, disabled, traceSourceLabel, onNavigate: onJump }: {
  currentStep: number;
  availableThrough: number;
  completedThrough?: number;
  summaries: readonly string[];
  labels?: readonly string[];
  benchmark?: boolean;
  traceSourceLabel?: string;
  disabled?: boolean;
  onNavigate: (s: number) => void;
}) {
  const { t } = useI18n();
  const steps = labels ? experimentSteps.slice(0, labels.length) : experimentSteps;
  return (
    <div aria-label={t('evaluation.experimentWizard.steps')} className="flex-wrap" style={{
      display: 'flex', alignItems: 'center', gap: 6,
      background: 'var(--card-bg)', border: '1px solid var(--card-border)',
      borderRadius: 12, padding: '9px 14px', marginBottom: 16,
    }}>
      {steps.map((key, i) => {
        const idx = i + 1;
        const active = idx === step;
        const done = !active && idx <= (completedThrough ?? step - 1);
        const reachable = idx <= maxVisited;
        return (
          <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }} className="min-w-36">
            <button
              type="button"
              aria-current={active ? 'step' : undefined}
              onClick={() => onJump(idx)}
              disabled={!reachable || disabled}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0,
                padding: '4px 8px', borderRadius: 8, border: 'none', textAlign: 'left',
                background: active ? 'var(--primary-subtle)' : 'none',
                cursor: reachable ? 'pointer' : 'default',
              }}
            >
              <span style={{
                width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                display: 'inline-grid', placeItems: 'center', fontSize: 11, fontWeight: 800,
                background: active ? 'var(--primary)' : done ? 'var(--tag-green-bg)' : 'var(--background-secondary)',
                border: done ? '1.5px solid var(--tag-green-fg)' : '1.5px solid transparent',
                color: active ? 'var(--primary-foreground)' : done ? 'var(--tag-green-fg)' : 'var(--foreground-muted)',
              }}>
                {done ? <CheckMark size={11} /> : idx}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                <span style={{
                  fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
                  color: active ? 'var(--primary)' : reachable ? 'var(--foreground)' : 'var(--foreground-muted)',
                }}>
                  {labels?.[i] || (key === 'traceSource' && traceSourceLabel) || t('evaluation.experimentWizard.' + (benchmark && key === 'traceSource' ? 'configureAnswer' : key))}
                  {!labels && idx === 3 && (
                    <span style={{
                      fontSize: 8.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4,
                      background: 'var(--background-secondary)', color: 'var(--foreground-muted)',
                      marginLeft: 4, verticalAlign: 1,
                    }}>
                      {t('evaluation.experimentWizard.optional')}
                    </span>
                  )}
                </span>
                <span style={{
                  fontSize: 10, color: 'var(--foreground-muted)', whiteSpace: 'nowrap',
                  overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%',
                }}>
                  {summaries[i]}
                </span>
              </span>
            </button>
            {idx < steps.length && (
              <span style={{ width: 20, height: 1, flexShrink: 0, background: 'var(--border-dark)' }} />
            )}
          </div>
        );
      })}
    </div>
  );
}
