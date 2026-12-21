'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { readEvaluationVersion } from '@/lib/api/modules/evaluation/evaluation-details';
import { useI18n } from '@/i18n/provider';

export function EvaluationRedirect({ projectId, id }: { projectId: string; id: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    readEvaluationVersion(projectId, id, controller.signal).then(({ skillName, version }) => {
      if (controller.signal.aborted) return;
      if (skillName) {
        router.replace(`/skill-eval?${new URLSearchParams({ skill: skillName, version: String(version), view: 'static' })}`);
      } else {
        setError(new Error(t('evaluation.evaluationRedirect.thisEvaluationHasNoAssociatedSkill') + ' · WEB_EVALUATION_SKILL_MISSING'));
      }
    }, failure => { if (!controller.signal.aborted) setError(failure); });
    return () => controller.abort();
  }, [projectId, id, router, t]);
  return error === undefined
    ? <p role="status" className="text-sm text-foreground-muted">{t('evaluation.evaluationRedirect.openingTheAssociatedSkillEvaluation')}</p>
    : <div role="alert" className="space-y-2 text-sm">
      <p className="break-words text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href={'/login?' + new URLSearchParams({ returnTo: '/evaluation/' + encodeURIComponent(id) })}
          className="text-primary hover:underline">{t('evaluation.evaluationRedirect.connectToProject')}</Link>}
    </div>;
}
