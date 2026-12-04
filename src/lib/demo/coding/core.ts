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

import { requireCoreControlContext } from '@/lib/storage-core/control-context';
import { diagnosisCoreRequest, readCoreDiagnosis } from '@/lib/storage-core/diagnosis-consumer';
import { readTraceExecution } from '@/lib/storage-core/evidence';
import { withCoreExperiments } from '@/lib/storage-core/experiments';
import { requestCore } from '@/lib/storage-core/server';

export function demoCoreRequest(method = 'GET') {
  const { actor, request } = requireCoreControlContext();
  const url = new URL(request?.url || 'http://localhost/api/demo/coding');
  url.search = new URLSearchParams({ workspace_id: actor.workspace }).toString();
  return new Request(url, { method, headers: { authorization: 'Bearer ' + actor.token } });
}

export async function readDemoCore<T>(path: string, fields: Record<string, string> = {}, method = 'GET', body?: object): Promise<T> {
  const { actor, options } = requireCoreControlContext();
  const params = new URLSearchParams({ ...fields, workspace_id: actor.workspace });
  const { data } = await requestCore('/v1/compat/' + path + '?' + params, {
    method,
    token: actor.token,
    body: body === undefined ? undefined : JSON.stringify(body),
    responseLimit: 128 * 1024 * 1024,
    timeoutMs: 65_000,
  }, options.fetcher || fetch);
  return data.value as T;
}

export interface DemoExecution {
  id: string;
  taskId: string;
  timestamp?: string;
  isSubagent?: boolean;
  tokens?: number | null;
  cost?: number | null;
  latency?: number | null;
  toolCallErrorCount?: number | null;
}

interface DemoTraceSource {
  trace_id: string;
  owner_principal_id: string;
  execution: DemoExecution | null;
}

export async function listDemoTraceSources(user: string, references: string[]) {
  if (!references.length) return [];
  const { actor } = requireCoreControlContext();
  const rows = await readDemoCore<DemoTraceSource[]>('observe/session-sources', {
    query: JSON.stringify({ references, legacy_username: user, include_session: false, limit: 2000 }),
  });
  return rows.filter(row => row.owner_principal_id === actor.principal);
}

export async function listDemoTraceTree(user: string, references: string[]) {
  const byId = new Map<string, DemoExecution>();
  let next = await listDemoTraceSources(user, references);
  while (next.length) {
    const executions = next.flatMap(row => row.execution && !byId.has(row.execution.id) ? [row.execution] : []);
    if (!executions.length) break;
    if (byId.size + executions.length > 2000) throw Object.assign(new Error('示例 Trace 数量超过处理上限'), { status: 413 });
    for (const execution of executions) byId.set(execution.id, execution);
    const children = new Set<string>();
    for (let start = 0; start < executions.length; start += 256) {
      const tasks = executions.slice(start, start + 256).map(execution => execution.taskId);
      const relations = await readDemoCore<Record<string, { children: Array<{ state: string; executionId?: string }> }>>(
        'observe/session-relations', { task_ids: JSON.stringify(tasks) },
      );
      for (const relation of Object.values(relations)) {
        for (const child of relation.children) {
          if (child.state === 'resolved' && child.executionId && !byId.has(child.executionId)) children.add(child.executionId);
        }
      }
    }
    if (children.size > 2000) throw Object.assign(new Error('示例 Trace 数量超过处理上限'), { status: 413 });
    next = await listDemoTraceSources(user, [...children]);
  }
  return [...byId.values()];
}

export async function withDemoDiagnosis<T>(action: () => Promise<T>): Promise<T> {
  return withCoreExperiments(demoCoreRequest(), action, requireCoreControlContext().options);
}

export async function findDemoDiagnosis(executionId: string, doneOnly = false) {
  const { options } = requireCoreControlContext();
  const source = await readTraceExecution(demoCoreRequest(), { executionId }, options).catch(error => {
    if (error?.status === 404) return null;
    throw error;
  });
  if (!source) return null;
  return withDemoDiagnosis(async () => {
    const rows = await diagnosisCoreRequest<Array<{ id: string; status: string }>>('list', {
      trace_id: source.evidence.manifest.trace_id,
    });
    const latest = rows.find(row => !doneOnly || row.status === 'done');
    return latest ? readCoreDiagnosis(latest.id) : null;
  });
}
