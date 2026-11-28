'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, ChevronRight, Download, FileJson, LogIn, Moon, RefreshCw, Sun, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { ApiRequestError, createObservationClient, errorMessage, type TraceDetail, type TraceSummary } from '@/lib/api/observation';
import { useTheme } from '@/lib/client/theme-context';

const api = createObservationClient();
const formatTime = (value: string) => {
  const time = new Date(value);
  return Number.isNaN(time.valueOf()) ? value : time.toLocaleString('zh-CN', { hour12: false });
};

export function TraceWorkspace({ projectId, initialTraceId }: { projectId: string; initialTraceId?: string }) {
  const router = useRouter();
  const { isDark, toggleTheme } = useTheme();
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [needsLogin, setNeedsLogin] = useState(false);
  const [detail, setDetail] = useState<TraceDetail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();
  const [importOpen, setImportOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const listRequest = useRef<AbortController | undefined>(undefined);
  const importRequest = useRef<AbortController | undefined>(undefined);
  const exportRequest = useRef<AbortController | undefined>(undefined);

  const load = useCallback(async (cursor?: string) => {
    listRequest.current?.abort();
    const controller = listRequest.current = new AbortController();
    setLoading(true); setError(undefined); setNeedsLogin(false);
    try {
      const result = await api.list(projectId, controller.signal, cursor);
      if (controller.signal.aborted) return;
      setTraces(previous => cursor ? [...previous, ...result.items] : result.items);
      setNextCursor(result.nextCursor);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(errorMessage(failure));
      setNeedsLogin(failure instanceof ApiRequestError && failure.status === 401);
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => { listRequest.current?.abort(); importRequest.current?.abort(); };
  }, [load]);

  useEffect(() => {
    setDetail(undefined); setDetailError(undefined);
    setExporting(false); setExportError(undefined);
    if (!initialTraceId) { setDetailLoading(false); return; }
    const controller = new AbortController();
    setDetailLoading(true);
    api.detail(projectId, initialTraceId, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail(value);
    }).catch(failure => {
      if (!controller.signal.aborted) setDetailError(errorMessage(failure));
    }).finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
    return () => { controller.abort(); exportRequest.current?.abort(); };
  }, [projectId, initialTraceId]);

  async function importFile() {
    if (!file || importing) return;
    const controller = importRequest.current = new AbortController();
    setImporting(true); setImportError(undefined); setNotice(undefined);
    try {
      const result = await api.importTrace(projectId, await file.arrayBuffer(), controller.signal);
      if (controller.signal.aborted) return;
      setImportOpen(false); setFile(undefined);
      setNotice(result.spanCount === undefined
        ? `导入完成：${result.executionCount} 条执行记录，${result.subagentCount} 个子 Agent。`
        : `导入完成：${result.spanCount} 个 Span。`);
      await load();
      router.push(`/trace/${encodeURIComponent(result.rootExecutionId)}`);
    } catch (failure) {
      if (!controller.signal.aborted) setImportError(errorMessage(failure));
    } finally { if (!controller.signal.aborted) setImporting(false); }
  }

  async function exportDetail(traceId: string) {
    const controller = exportRequest.current = new AbortController();
    setExporting(true); setExportError(undefined);
    try {
      const content = await api.exportTrace(projectId, traceId, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(content);
      const download = document.createElement('a');
      download.href = url;
      download.download = `trace-${traceId}.json`;
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (!controller.signal.aborted) setExportError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/trace" projectId={projectId} />
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-border px-6">
        <div className="flex items-center gap-2 text-sm"><span className="text-foreground-muted">观测</span><ChevronRight size={14} /><span>Trace</span></div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" aria-label={isDark ? '切换浅色主题' : '切换深色主题'} onClick={toggleTheme}>{isDark ? <Sun /> : <Moon />}</Button>
          <Button variant="ghost" size="sm" asChild><Link href="/login"><LogIn />连接会话</Link></Button>
        </div>
      </header>
      <PageContainer>
        <PageHeader title="Trace" description="导入 Agent 运行记录，查看 Trace 与 Span 的父子关系。" actions={<>
          <Button variant="outline" disabled={loading} onClick={() => void load()}><RefreshCw className={loading ? 'animate-spin' : ''} />刷新</Button>
          <Button onClick={() => { setImportOpen(true); setImportError(undefined); }}><Upload />导入 Trace</Button>
        </>} />
        {notice && <p role="status" className="mb-4 rounded-md border border-success-border bg-success-subtle p-3 text-sm text-success">{notice}</p>}
        {error && <div role="alert" className="mb-4 rounded-md border border-error-border bg-error-subtle p-4 text-sm text-error">
          <p className="break-words">{error}</p>{needsLogin && <Link className="mt-2 inline-block underline" href="/login">连接会话后重试</Link>}
        </div>}
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(330px,0.9fr)_minmax(0,1.3fr)]">
          <section aria-label="Trace 列表" className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center justify-between border-b border-border px-4 py-3 text-sm"><h2 className="font-medium">运行记录</h2><span className="text-foreground-muted">已加载 {traces.length} 条</span></div>
            {loading && traces.length === 0 ? <p role="status" className="p-8 text-sm text-foreground-muted">正在加载 Trace…</p> : traces.length === 0 ?
              <EmptyState icon={FileJson} title={error ? '运行记录暂不可用' : '还没有 Trace'} description={error ? '修复上方错误后刷新列表。' : '导入已有 Trace 文件后，可在这里查看运行记录。'} /> :
              <div className="divide-y divide-border">{traces.map(trace => <Link key={trace.traceId} href={`/trace/${encodeURIComponent(trace.traceId)}`} aria-current={initialTraceId === trace.traceId ? 'true' : undefined} className={`block p-4 transition-colors hover:bg-background-secondary ${initialTraceId === trace.traceId ? 'bg-primary-subtle' : ''}`}>
                <div className="mb-2 flex items-start justify-between gap-3"><span className="break-words text-sm font-medium">{trace.name || '未命名 Trace'}</span><span className="shrink-0 text-xs text-foreground-muted">{trace.spanCount} Spans</span></div>
                <code className="block break-all text-xs text-foreground-secondary">{trace.traceId}</code><time className="mt-2 block text-xs text-foreground-muted">{formatTime(trace.startedAt)}</time>
              </Link>)}</div>}
            {nextCursor && <div className="border-t border-border p-3"><Button variant="outline" className="w-full" disabled={loading} onClick={() => void load(nextCursor)}>{loading ? '正在加载…' : '加载更多'}</Button></div>}
          </section>
          <section aria-label="Trace 详情" className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center gap-3 border-b border-border px-4 py-3">
              <h2 className="text-sm font-medium">Trace 详情</h2>
              <div className="ml-auto flex items-center gap-3">
                {detail && detail.traceId === initialTraceId && <Button variant="outline" size="sm" disabled={exporting} onClick={() => void exportDetail(detail.traceId)}>
                  <Download />{exporting ? '正在导出…' : '导出 Trace'}
                </Button>}
                {initialTraceId && <Link className="inline-flex items-center gap-1 text-xs text-foreground-muted hover:text-primary" href="/trace"><ArrowLeft size={13} />取消选择</Link>}
              </div>
            </div>
            {exportError && <p role="alert" className="break-words px-4 pb-2 pt-3 text-sm text-error">{exportError}</p>}
            {detailLoading ? <p role="status" className="p-8 text-sm text-foreground-muted">正在加载详情…</p> : detailError ? <p role="alert" className="break-words p-5 text-sm text-error">{detailError}</p> : detail ? <>
              <div className="border-b border-border p-4"><code className="break-all text-xs">{detail.traceId}</code><p className="mt-2 text-xs text-foreground-muted">{detail.spans.length} Spans · 纳秒时间保持原始精度</p></div>
              <div className="divide-y divide-border">{detail.spans.map(span => <details key={span.spanId} className="group px-4 py-3" open={detail.spans.length === 1}>
                <summary className="cursor-pointer text-sm font-medium"><span className="ml-1">{span.name || '未命名 Span'}</span></summary>
                <dl className="mt-3 space-y-2 text-xs"><div><dt className="text-foreground-muted">Span ID</dt><dd className="break-all font-mono">{span.spanId}</dd></div>
                  <div><dt className="text-foreground-muted">父 Span ID</dt><dd className="break-all font-mono">{span.parentSpanId || '根 Span'}</dd></div>
                  <div><dt className="text-foreground-muted">开始时间（Unix 纳秒）</dt><dd className="break-all font-mono">{span.startTimeUnixNano}</dd></div>
                  <div><dt className="text-foreground-muted">结束时间（Unix 纳秒）</dt><dd className="break-all font-mono">{span.endTimeUnixNano ?? '尚未结束'}</dd></div>
                </dl><pre className="mt-3 max-h-72 overflow-auto rounded-md bg-background-secondary p-3 text-xs">{JSON.stringify(span.attributes, null, 2)}</pre>
              </details>)}</div>
            </> : <EmptyState icon={Activity} title="选择一条 Trace" description="从左侧列表打开运行记录，查看 Span 和调用关系。" />}
          </section>
        </div>
      </PageContainer>
    </main>
    {importOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="import-title" className="w-full max-w-lg rounded-lg border border-border bg-card p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between"><h2 id="import-title" className="text-lg font-semibold">导入 Trace</h2><Button variant="ghost" size="icon" aria-label="关闭导入" disabled={importing} onClick={() => setImportOpen(false)}><X /></Button></div>
        <p className="mb-5 text-sm text-foreground-muted">选择导出的 JSON Trace 文件。导入到当前项目：<span className="font-mono text-foreground">{projectId}</span></p>
        <label className="block rounded-lg border border-dashed border-border p-6"><span className="mb-3 flex items-center gap-2 text-sm"><FileJson size={18} />选择 JSON 文件</span><input type="file" accept=".json,application/json" disabled={importing} onChange={event => { setFile(event.target.files?.[0]); setImportError(undefined); }} className="w-full text-sm" /></label>
        {file && <p className="mt-3 text-xs text-foreground-secondary">{file.name} · {file.size.toLocaleString()} 字节</p>}
        {importError && <p role="alert" className="mt-4 break-words rounded-md bg-error-subtle p-3 text-sm text-error">{importError}</p>}
        <div className="mt-6 flex justify-end gap-2"><Button variant="outline" disabled={importing} onClick={() => setImportOpen(false)}>取消</Button><Button disabled={!file || importing} onClick={() => void importFile()}>{importing ? '正在导入…' : '开始导入'}</Button></div>
      </section>
    </div>}
  </div>;
}
