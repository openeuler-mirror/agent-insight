'use client';

import { CircleHelp, Sparkles, X } from 'lucide-react';
import { useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';

const key = 'diagnosis.capabilities.';
const modes = [
  'factsAndContext', 'constraintsAndGoals', 'judgmentAndAttribution', 'planAndExecution',
  'toolsAndOperations', 'verificationAndCompletion', 'environmentAndPlatform', 'resourcesAndLimits', 'repetition',
] as const;

export function AgentDebugCapabilitySheet() {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  return <>
    <Button type="button" size="sm" variant="outline" title={t(key + 'title')}
      onClick={() => dialog.current?.showModal()}>
      <CircleHelp size={13} aria-hidden />{t(key + 'trigger')}
    </Button>
    <dialog aria-labelledby={title} aria-describedby={description} ref={dialog}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(92vw,560px)] max-w-none overflow-hidden border-l border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/45">
      <div className="flex h-full min-h-0 flex-col">
        <header className="relative shrink-0 border-b border-border px-5 py-5 pr-12">
          <p className="mb-1 flex items-center gap-2 text-[10.5px] font-bold tracking-[0.14em] text-primary">
            <Sparkles size={16} aria-hidden />{t(key + 'heading')}
          </p>
          <h2 className="text-lg font-extrabold tracking-tight" id={title}>{t(key + 'title')}</h2>
          <p className="text-[12.5px] leading-6 text-foreground-muted" id={description}>{t(key + 'description')}</p>
          <Button type="button" size="icon" variant="ghost" className="absolute top-4 right-4 size-7"
            aria-label={t('common.close')} onClick={() => dialog.current?.close()}><X size={14} aria-hidden /></Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          <ol className="space-y-2">
            {modes.map((mode, index) => <li key={mode} className="flex items-start gap-3 rounded-lg border border-border bg-card px-3.5 py-3 shadow-sm">
              <span className="grid size-6 shrink-0 place-items-center rounded-md border border-primary-border bg-primary-subtle text-[10.5px] font-bold text-primary"
                aria-hidden>{index + 1}</span>
              <div className="min-w-0">
                <h3 className="text-[13px] font-bold leading-6">{t(key + mode + 'Title')}</h3>
                <p className="mt-0.5 text-xs leading-5 text-foreground-muted">{t(key + mode + 'Description')}</p>
              </div>
            </li>)}
          </ol>
          <p className="mt-4 rounded-lg border border-border bg-background-secondary px-3.5 py-3 text-xs leading-5 text-foreground-muted">
            {t(key + 'additionalPatterns')}
          </p>
        </div>
      </div>
    </dialog>
  </>;
}
