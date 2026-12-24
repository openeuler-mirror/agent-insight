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

import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { trajectoryReferenceLimit, type TrajectoryCaseConfig, type TrajectoryReference } from '@/lib/modules/evaluation/trajectory-analysis';
import { ConfigMultiSelect, type ConfigOption } from './ConfigMultiSelect';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

const api = createEvaluationClient();
const prefix = 'evaluation.trajectoryCaseConfig.';

export function TrajectoryCaseConfiguration({ projectId, value, change, evaluatorOptions, disabled, evaluatorFeedback }: {
  projectId: string;
  value: TrajectoryCaseConfig;
  change(next: TrajectoryCaseConfig): void;
  evaluatorOptions: readonly ConfigOption[];
  disabled: boolean;
  evaluatorFeedback?: ReactNode;
}) {
  const { t } = useI18n();
  const [browsing, setBrowsing] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const read = useCallback((signal: AbortSignal) => api.list(projectId, cursor, signal), [projectId, cursor]);
  const data = useInsightRead(read, browsing, projectId);
  const options = new Map<string, TrajectoryReference>();
  for (const { id, name, revision, digest, caseCount } of data?.data?.items ?? []) {
    options.set(id, { id, name, revision, digest, caseCount });
  }
  for (const selected of value.references) options.set(selected.id, selected);
  const datasets = [...options.values()].map(item => ({ id: item.id, name: item.name,
    meta: t(prefix + 'datasetMeta', { count: item.caseCount, revision: item.revision }) }));
  const selection = (ids: string[]) => {
    change({ ...value, references: ids.flatMap(id => options.get(id) ?? []) });
  };
  return <div className="space-y-2 rounded-md border border-border bg-background p-3">
    <ConfigMultiSelect label={t(prefix + 'datasets')} placeholder={t(prefix + 'pickDatasets')} disabled={disabled}
      options={datasets} empty={data?.data && t(prefix + 'noDatasets')} limit={trajectoryReferenceLimit}
      selectedIds={value.references.map(item => item.id)} onChange={selection} onOpen={() => setBrowsing(true)}
      footer={<>
        {!data?.data && <div className="px-2"><InsightReadState state={data} loading={t('evaluation.trajectoryRunForm.loadingDatasets')} /></div>}
        {(cursor || data?.data?.nextCursor) && <div className="flex flex-wrap gap-2 border-t border-border px-2 py-1">
          {cursor && <Button type="button" size="sm" variant="ghost" onClick={() => setCursor(undefined)} disabled={data?.retained}>
            {t('evaluation.trajectoryRunForm.firstDatasetPage')}
          </Button>}
          {data?.data?.nextCursor && <Button type="button" size="sm" variant="ghost" disabled={data.retained}
            onClick={() => setCursor(data.data?.nextCursor)}>{t('evaluation.trajectoryRunForm.loadMoreDatasets')}</Button>}
        </div>}
      </>} />
    <ConfigMultiSelect label={t('evaluation.trajectoryRunForm.evaluators')} placeholder={t(prefix + 'pickEvaluators')}
      options={evaluatorOptions} selectedIds={value.evaluatorIds} disabled={disabled} empty={t(prefix + 'noEvaluators')}
      onChange={evaluatorIds => change({ ...value, evaluatorIds })} footer={evaluatorFeedback} />
    <p className="text-xs text-foreground-muted">{t(prefix + 'hint')}</p>
  </div>;
}
