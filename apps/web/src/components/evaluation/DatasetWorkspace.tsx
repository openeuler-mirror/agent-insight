'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type { DatasetDraft, DatasetSummary, DatasetVersion } from '@/lib/api/evaluation';
import { errorMessage } from '@/lib/api/observation';

const api = createEvaluationClient();
const textControl = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
const kindName = { ideal_output: '理想输出', trajectory: '轨迹' };

function readArray(raw: FormDataEntryValue | null, label: string): unknown[] {
  let result: unknown;
  try { result = JSON.parse(String(raw || '[]')) as unknown; } catch {
    throw new Error(`${label}需要有效的 JSON 数组。 · WEB_DATASET_INVALID_JSON`);
  }
  if (!Array.isArray(result)) throw new Error(`${label}需要有效的 JSON 数组。 · WEB_DATASET_INVALID_JSON`);
  return result;
}

function DatasetForm({ projectId, existing, onSaved, onCancel }: {
  projectId: string;
  existing?: DatasetVersion;
  onSaved: (saved: DatasetVersion) => void;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{ content: string; key: string } | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError('');
    const data = new FormData(event.currentTarget);
    let draft: DatasetDraft;
    try {
      draft = {
        name: String(data.get('name')),
        description: String(data.get('description')),
        targetAgent: String(data.get('targetAgent')),
        targetSkill: String(data.get('targetSkill')),
        tags: String(data.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean),
        datasetKind: data.get('kind') === 'trajectory' ? 'trajectory' : 'ideal_output',
        fields: readArray(data.get('fields'), '自定义字段'),
        cases: readArray(data.get('cases'), 'Case'),
      };
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    const content = JSON.stringify(draft);
    if (request.current?.content !== content) request.current = { content, key: crypto.randomUUID() };
    const { key } = request.current;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    try {
      const saved = existing
        ? await api.replace(projectId, existing.id, existing.revision, draft, key, controller.signal)
        : await api.create(projectId, draft, key, controller.signal);
      if (!controller.signal.aborted) onSaved(saved);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <form className="max-w-3xl space-y-4 rounded-lg border border-border bg-background p-5" onSubmit={submit}>
      <label className="block space-y-1 text-sm">名称<Input name="name" defaultValue={existing?.name} required maxLength={100} /></label>
      <label className="block space-y-1 text-sm">类型
        <select className={textControl} name="kind" defaultValue={existing?.datasetKind ?? 'ideal_output'}>
          <option value="ideal_output">理想输出</option>
          <option value="trajectory">轨迹</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">说明
        <textarea className={textControl} name="description" defaultValue={existing?.description} maxLength={2000} rows={2} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">目标 Agent<Input name="targetAgent" defaultValue={existing?.targetAgent} maxLength={128} /></label>
        <label className="block space-y-1 text-sm">目标 Skill<Input name="targetSkill" defaultValue={existing?.targetSkill} maxLength={128} /></label>
      </div>
      <label className="block space-y-1 text-sm">标签（逗号分隔）<Input name="tags" defaultValue={existing?.tags.join(', ')} /></label>
      <label className="block space-y-1 text-sm">自定义字段（JSON）
        <textarea className={textControl + ' font-mono'} name="fields" defaultValue={JSON.stringify(existing?.fields ?? [], null, 2)} rows={3} />
      </label>
      <label className="block space-y-1 text-sm">Case（JSON）
        <textarea className={textControl + ' font-mono'} name="cases" defaultValue={JSON.stringify(existing?.cases ?? [], null, 2)} rows={7} />
        <small className="block text-foreground-muted">每项填写 input，可添加 expectedOutput、evaluationFocus、trajectory 和 values。</small>
      </label>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? '正在保存…' : '保存评测集'}</Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>取消</Button>
      </div>
    </form>
  );
}

function DatasetList({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<DatasetSummary[]>([]);
  const [next, setNext] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const active = new AbortController();
    setLoading(true);
    setError('');
    api.list(projectId, cursor, active.signal).then(page => {
      if (!active.signal.aborted) { setItems(page.items); setNext(page.nextCursor); }
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!active.signal.aborted) setLoading(false);
    });
    return () => active.abort();
  }, [projectId, cursor, refresh]);

  return (
    <>
      <PageHeader title="评测集" description="管理可复用的 Case 与参考输出。" actions={<Button asChild><Link href="/dataset/new">创建评测集</Link></Button>} />
      {error && <p role="alert" className="mb-3 break-words text-sm text-error">{error}</p>}
      {loading && <p role="status" className="text-sm text-foreground-muted">正在加载评测集…</p>}
      {!loading && !error && !items.length && <p className="rounded-lg border border-border p-6 text-sm text-foreground-muted">暂无评测集。</p>}
      {items.length > 0 &&
        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary text-foreground-muted"><tr><th className="p-3">名称</th><th className="p-3">类型</th><th className="p-3">版本</th><th className="p-3">Case</th></tr></thead>
            <tbody>
              {items.map(item => <tr key={item.id} className="border-t border-border">
                <td className="p-3"><Link className="font-medium text-primary hover:underline" href={`/dataset/${encodeURIComponent(item.id)}`}>{item.name}</Link></td>
                <td className="p-3">{kindName[item.datasetKind]}</td><td className="p-3">{item.revision}</td><td className="p-3">{item.caseCount}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}
      <div className="mt-4 flex gap-2">
        <Button variant="outline" size="sm" disabled={loading} onClick={() => setRefresh(value => value + 1)}>刷新</Button>
        {cursor && <Button variant="outline" size="sm" disabled={loading} onClick={() => setCursor(undefined)}>首页</Button>}
        {next && <Button variant="outline" size="sm" disabled={loading || !!error} onClick={() => setCursor(next)}>下一页</Button>}
      </div>
    </>
  );
}

function DatasetDetail({ projectId, id, revision }: { projectId: string; id: string; revision?: string }) {
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const active = new AbortController();
    api.get(projectId, id, revision, active.signal).then(saved => {
      if (!active.signal.aborted) setDataset(saved);
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    });
    return () => active.abort();
  }, [projectId, id, revision]);

  if (error) return <p role="alert" className="break-words text-sm text-error">{error}</p>;
  if (!dataset) return <p role="status" className="text-sm text-foreground-muted">正在加载评测集…</p>;
  if (editing) return (
    <>
      <PageHeader title={`编辑 ${dataset.name}`} description={`以版本 ${dataset.revision} 为基础，保存后生成新版本。`} />
      <DatasetForm projectId={projectId} existing={dataset} onCancel={() => setEditing(false)} onSaved={saved => { setDataset(saved); setEditing(false); }} />
    </>
  );

  const itemUrl = `/dataset/${encodeURIComponent(id)}`;
  const prior = BigInt(dataset.revision) - 1n;
  return (
    <>
      <Link className="mb-4 w-fit text-sm text-primary hover:underline" href="/dataset">返回评测集列表</Link>
      <PageHeader title={dataset.name} description={dataset.description} actions={!revision &&
        <Button onClick={() => setEditing(true)}>编辑</Button>} />
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-foreground-muted">
        <span>{kindName[dataset.datasetKind]}</span><span>版本 {dataset.revision}</span><span>{dataset.caseCount} 个 Case</span>
        {dataset.targetAgent && <span>目标 Agent {dataset.targetAgent}</span>}
        {dataset.targetSkill && <span>目标 Skill {dataset.targetSkill}</span>}
        {prior > 0n && <Link className="text-primary hover:underline" href={`${itemUrl}?revision=${prior}`}>查看上一版本</Link>}
        {revision && <Link className="text-primary hover:underline" href={itemUrl}>回到最新版本</Link>}
      </div>
      {dataset.cases.length ? <ul className="divide-y divide-border rounded-lg border border-border">
        {dataset.cases.map(item => <li key={item.id} className="p-4">
          <details>
            <summary className="cursor-pointer break-words text-sm font-medium">{item.id} · {item.input.slice(0, 120)}</summary>
            <dl className="mt-3 grid gap-3 break-words whitespace-pre-wrap text-sm">
              <div><dt className="font-medium">输入</dt><dd>{item.input}</dd></div>
              {item.expectedOutput && <div><dt className="font-medium">参考输出</dt><dd>{item.expectedOutput}</dd></div>}
              {item.trajectory && <div><dt className="font-medium">参考轨迹</dt><dd>{item.trajectory}</dd></div>}
              {item.evaluationFocus && <div><dt className="font-medium">评测关注点</dt><dd>{item.evaluationFocus}</dd></div>}
              {dataset.fields.map(field => Object.hasOwn(item.values, field.key) &&
                <div key={field.key}><dt className="font-medium">{field.label}</dt><dd>{JSON.stringify(item.values[field.key], null, 2)}</dd></div>)}
            </dl>
          </details>
        </li>)}
      </ul> : <p className="rounded-lg border border-border p-6 text-sm text-foreground-muted">此版本暂无 Case。</p>}
    </>
  );
}

export function DatasetWorkspace({ projectId, mode = 'list', id, revision }: {
  projectId: string;
  mode?: 'list' | 'create' | 'detail';
  id?: string;
  revision?: string;
}) {
  const router = useRouter();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/dataset" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          {mode === 'list' && <DatasetList projectId={projectId} />}
          {mode === 'create' && <>
            <PageHeader title="创建评测集" />
            <DatasetForm projectId={projectId} onCancel={() => router.push('/dataset')}
              onSaved={saved => router.push(`/dataset/${encodeURIComponent(saved.id)}`)} />
          </>}
          {mode === 'detail' && id && <DatasetDetail key={`${id}@${revision ?? 'latest'}`} projectId={projectId} id={id} revision={revision} />}
        </PageContainer>
      </main>
    </div>
  );
}
