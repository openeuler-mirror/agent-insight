'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { ArrowRight, Lightbulb } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Button } from '@/components/shared/ui/button';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { createOptimizationClient } from '@/lib/api/modules/optimization/optimization';
import type { DiagnosisSkillGroup } from '@/lib/modules/diagnosis/diagnosis-navigation';

const api = createOptimizationClient();

export function DiagnosisSkillSuggestions({ projectId, group, actions }: {
  projectId: string;
  group: DiagnosisSkillGroup;
  actions: string[];
}) {
  const { t } = useI18n();
  const { name, version, digest, href } = group;
  const [retry, setRetry] = useState(0);
  const read = useCallback(async (signal: AbortSignal) => {
    const result = await api.getVersion(projectId, name, version, signal);
    return result.name === name && result.version === version && result.skill?.revision === String(version) &&
      result.skill.digest === digest;
  }, [projectId, name, version, digest, retry]);
  const match = useInsightRead(read);

  return <section className="min-w-0 space-y-2 text-sm">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 basis-32 grow flex-wrap items-center gap-x-2 gap-y-1">
        <h6 className="flex items-center gap-1.5 font-semibold">
          <Lightbulb className="size-4 shrink-0 text-primary" aria-hidden />{t('diagnosis.runParity.skillSuggestions')}
        </h6>
        <span className="min-w-0 rounded-md bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary [overflow-wrap:anywhere]">{group.member && group.member + ' · '}{name} v{version}</span>
      </div>
      {match?.data && <Button size="sm" className="ml-auto shrink-0 text-xs" asChild>
        <Link href={href}>{t('optimization.experiments.openSkillOptimization')}<ArrowRight aria-hidden /></Link>
      </Button>}
    </header>
    {actions.length === 1 ? <p className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{actions[0]}</p>
      : actions.length > 1 && <ol className="list-decimal space-y-2 pl-5 marker:font-semibold marker:text-primary">
        {actions.map((action, index) => <li key={index} className="whitespace-pre-wrap pl-1 leading-relaxed [overflow-wrap:anywhere]">{action}</li>)}
      </ol>}
    {match?.data === false && <p role="status" className="text-xs text-foreground-muted">{t('diagnosis.runParity.baselineMismatch')}</p>}
    {match && 'error' in match && <p role="alert" className="text-xs text-foreground-secondary">
      {t('diagnosis.runParity.versionUnavailable')}
      <button className="ml-2 text-primary hover:underline" onClick={() => setRetry(n => n + 1)}>{t('diagnosis.runParity.retryBaseline')}</button>
    </p>}
  </section>;
}
