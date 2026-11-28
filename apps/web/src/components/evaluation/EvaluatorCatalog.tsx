'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createEvaluationClient, type EvaluatorDescriptor } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

const api = createEvaluationClient();
const labels: Record<string, { name: string; description: string }> = {
  'preset-text-rouge': { name: 'ROUGE 指标评估', description: '比较生成文本和参考答案的词语与序列重叠。' },
  'preset-text-exact-match': { name: '完全精确匹配', description: '区分大小写，判断最终输出是否与任一参考答案完全一致。' },
  'preset-text-entity-f1': { name: '实体 F1 匹配', description: '对两个 JSON 实体列表做一对一匹配，计算精确率与召回率的调和平均。' },
};

export function EvaluatorCatalog({ projectId }: { projectId: string }) {
  const [result, setResult] = useState<{ items: EvaluatorDescriptor[] } | { error: unknown }>();
  useEffect(() => {
    const request = new AbortController();
    api.listEvaluators(projectId, request.signal).then(
      response => { if (!request.signal.aborted) setResult(response); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [projectId]);

  if (!result) return <p role="status" className="text-sm text-foreground-muted">正在读取评估器…</p>;
  if ('error' in result) return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-4">
      <p className="text-sm text-error">{errorMessage(result.error)}</p>
      {result.error instanceof ApiRequestError && result.error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">连接项目</Link>}
    </div>
  );
  if (!result.items.length) return <p className="text-sm text-foreground-muted">当前没有已注册的评估器。</p>;
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {result.items.map(({ key, version, required }) => (
        <li key={key + '@' + version} className="rounded-lg border border-border bg-background-secondary p-5">
          <h2 className="font-medium">{labels[key]?.name ?? key}</h2>
          {labels[key] && <p className="mt-2 text-sm text-foreground-muted">{labels[key].description}</p>}
          <dl className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            <div className="flex gap-1"><dt className="text-foreground-muted">版本</dt><dd>{version}</dd></div>
            <div className="flex gap-1"><dt className="text-foreground-muted">输入</dt><dd>{required.map(item =>
              item === 'output' ? 'Agent 输出' : item === 'reference' ? '参考答案' : item).join('、')}</dd></div>
          </dl>
        </li>
      ))}
    </ul>
  );
}
