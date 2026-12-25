'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import { createBenchmarkClient, type EnvironmentTask, type PreparationReference } from '@/lib/api/modules/evaluation/benchmark';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { ApiRequestError } from '@/lib/shared/errors/api-request';
import type { useEvaluationMutation } from './useEvaluationMutation';

const benchmark = createBenchmarkClient();
const management = createExperimentManagementApi();
const issuePrefix = 'evaluation.benchmarkExperimentForm.preparationIssue.';
const statusPrefix = 'evaluation.sameConfigExperiment.';
type Stage = 'checking' | 'queued' | 'preparing' | 'starting' | 'failed';

function waitForEnvironment(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 1500);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export function useSameConfigExperiment(projectId: string, id: string, run: ReturnType<typeof useEvaluationMutation>['run']) {
  const router = useRouter();
  const { t } = useI18n();
  const preparationKey = useRef<string>(undefined);
  const [stage, setStage] = useState<Stage>();
  const [duration, setDuration] = useState<EnvironmentTask['durationHint']>();

  function preparationIssue(task: EnvironmentTask) {
    const codes = task.issues.map(issue => issue.code);
    const known = codes.find(code => t(issuePrefix + code) !== issuePrefix + code);
    return createUiError(known ? issuePrefix + known : statusPrefix + 'preparationFailed',
      codes.join(' · ') || 'EXPERIMENT_ENVIRONMENT_NOT_READY');
  }

  function requestFailure(failure: unknown, key: string) {
    if (failure instanceof ApiRequestError) {
      const issue = issuePrefix + failure.details.code;
      const message = t(issue);
      return new ApiRequestError(failure.status, { ...failure.details, message: message === issue ? t(key) : message });
    }
    return createUiError(key);
  }

  function start(needsPreparation: boolean, onCreated?: (id: string) => void) {
    void run('copy', async (signal, key) => {
      let environment: PreparationReference | undefined;
      setDuration(undefined);
      try {
        if (needsPreparation) {
          setStage('checking');
          preparationKey.current ??= requestUuid();
          let task: EnvironmentTask | { state: 'skipped' };
          try {
            task = await benchmark.prepareReuse(projectId, id, preparationKey.current, signal);
            while (task.state === 'checking' || task.state === 'preparing') {
              signal.throwIfAborted();
              setStage(task.state === 'checking' && task.phase === 'queued' ? 'queued' : task.state);
              setDuration(task.durationHint);
              await waitForEnvironment(signal);
              task = await benchmark.preparation(projectId, task.taskId, signal);
            }
          } catch (failure) {
            signal.throwIfAborted();
            throw requestFailure(failure, statusPrefix + 'preparationFailed');
          }
          signal.throwIfAborted();
          if (task.state === 'ready') environment = task;
          else if (task.state !== 'skipped') {
            preparationKey.current = undefined;
            throw preparationIssue(task);
          }
        }
        signal.throwIfAborted();
        setStage('starting');
        try {
          const created = await management.copyExperiment(projectId, id, key, signal, environment);
          preparationKey.current = undefined;
          if (!signal.aborted) {
            if (onCreated) onCreated(created.id);
            else router.push('/experiments/' + encodeURIComponent(created.id));
          }
        } catch (failure) {
          signal.throwIfAborted();
          if (failure instanceof ApiRequestError && failure.details.code === 'BENCHMARK_SELECTION_CHANGED') {
            preparationKey.current = undefined;
            throw requestFailure(failure, statusPrefix + 'selectionChanged');
          }
          throw requestFailure(failure, statusPrefix + 'startFailed');
        }
      } catch (failure) {
        if (!signal.aborted) setStage('failed');
        throw failure;
      }
      if (!signal.aborted) setStage(undefined);
    });
  }

  const label = stage ? t(statusPrefix + (stage === 'queued' ? 'checking' : stage === 'failed' ? 'retry' : stage)) : undefined;
  const title = stage === 'queued' ? t('evaluation.benchmarkExperimentForm.preparationQueued') : undefined;
  const notice = stage === 'preparing' ? t(statusPrefix + (duration === 'first_install_minutes' ? 'firstInstall' : 'preparationInProgress')) : '';
  return { start, label, title, notice };
}
