'use client';

import { useEffect, useState } from 'react';
import { createAgentRuntimeApi, type BackgroundTasks } from '@/lib/api/modules/foundation/agent-runtime/agent-runtime';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';

const api = createAgentRuntimeApi();

export function BackgroundEvaluationTasks({ projectId, skill, version }: { projectId: string; skill: string; version: number }) {
  const { t } = useI18n();
  const [data, setData] = useState<BackgroundTasks>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const result = await api.background(projectId, { skill, version }, controller.signal);
        if (!controller.signal.aborted) { setData(result); setError(''); }
      } catch (failure) {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 2500);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [projectId, skill, version]);

  return <section className="my-4 space-y-2 text-sm">
    <h2 className="font-medium">{t('evaluation.backgroundEvaluationTasks.evaluationTaskStatus')}</h2>
    {error && <p className="text-error" role="alert">{error}</p>}
    {data && <>
      <p>{t('evaluation.backgroundEvaluationTasks.queuedRunningCompletedFailed', { queued: data.counts.queued, running: data.counts.running, done: data.counts.done, failed: data.counts.failed })}</p>
      <ul className="space-y-1">
        {data.tasks.map(task => <li key={task.id}>{task.label || task.taskType} ·
          {' ' + ({ queued: t('evaluation.backgroundEvaluationTasks.queued'), running: t('evaluation.backgroundEvaluationTasks.running'), done: t('evaluation.backgroundEvaluationTasks.done'), failed: t('evaluation.backgroundEvaluationTasks.failed') } as const)[task.status]}
          {task.error && <span className="text-error"> · {task.error.message} · {task.error.code} · {task.error.error_id}</span>}
        </li>)}
      </ul>
    </>}
  </section>;
}
