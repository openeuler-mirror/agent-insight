'use client';

import { useState } from 'react';
import Link from 'next/link';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { CustomEvaluatorCatalog } from './CustomEvaluatorWorkspace';
import { EvaluatorCatalog } from './EvaluatorCatalog';

const panelClass = 'flex min-h-0 flex-1 flex-col overflow-hidden';

export function EvaluatorLibrary({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [active, setActive] = useState<'custom' | 'preset'>('custom');
  const [presetVisited, setPresetVisited] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const showCreate = active === 'custom' && creating;
  return <>
    <WorkspaceTopBar title={t('nav.evalMetrics')} />
    <div className={'mx-auto flex min-h-0 w-full max-w-[1500px] flex-1 flex-col px-[22px] pt-[18px]' + (showCreate ? ' overflow-y-auto' : '')}>
      <div className="mb-2.5 flex shrink-0 flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="ai-badge ai-badge-b">Evaluators</span>
            {!showCreate && <span className="text-[11px] text-foreground-muted">{t('evaluation.evaluatorLibrary.' + active + 'Group')}</span>}
          </div>
          <h2 className="text-[22px] font-semibold leading-[1.2]">{t('nav.evalMetrics')}</h2>
          {!showCreate && <p className="mt-1.5 max-w-[820px] text-[12.5px] text-foreground-secondary">
            {t('evaluation.evaluatorLibrary.' + active + 'Description')}
          </p>}
        </div>
        {!showCreate && <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="outline"><Link href="/metrics/config">{t('web.pages.evalConfig')}</Link></Button>
          {active === 'preset' && <button type="button" className="ai-btn-s" onClick={() => setRefreshVersion(value => value + 1)}>
            {t('evaluation.experimentWorkspace.refresh')}
          </button>}
        </div>}
      </div>
      {!showCreate && <div role="tablist" aria-label={t('nav.evalMetrics')} className="flex shrink-0 gap-0.5 border-b border-border">
        {(['custom', 'preset'] as const).map(tab => <button type="button" key={tab} role="tab" id={'evaluator-tab-' + tab}
          aria-selected={active === tab} aria-controls={'evaluator-panel-' + tab}
          className={`-mb-px h-9 cursor-pointer rounded-t-[7px] border border-border px-4 text-[13px] ${active === tab
            ? 'border-b-2 border-b-primary bg-background font-semibold text-primary'
            : 'bg-background-secondary font-normal text-foreground'}`}
          onClick={() => {
            if (tab === 'preset') setPresetVisited(true);
            setActive(tab);
          }}>{t('evaluation.evaluatorLibrary.' + tab + 'Tab')}</button>)}
      </div>}
      <div role={showCreate ? undefined : 'tabpanel'} id="evaluator-panel-custom"
        aria-labelledby={showCreate ? undefined : 'evaluator-tab-custom'}
        hidden={active !== 'custom'} className={active === 'custom' ? showCreate ? 'shrink-0' : panelClass : undefined}>
        <CustomEvaluatorCatalog projectId={projectId} onCreateModeChange={setCreating} />
      </div>
      <div role="tabpanel" id="evaluator-panel-preset" aria-labelledby="evaluator-tab-preset"
        hidden={active !== 'preset'} className={active === 'preset' ? panelClass : undefined}>
        {presetVisited && <EvaluatorCatalog projectId={projectId} refreshVersion={refreshVersion} />}
      </div>
    </div>
  </>;
}
