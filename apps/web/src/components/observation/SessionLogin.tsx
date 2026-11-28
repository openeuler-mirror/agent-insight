'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Activity } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

export function SessionLogin({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token || busy) return;
    setBusy(true); setError(undefined);
    try {
      const response = await fetch('/session', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      if (!response.ok) {
        const body = await response.json();
        throw new ApiRequestError(response.status, body);
      }
      setToken(''); router.replace('/trace'); router.refresh();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  return <main className="flex min-h-screen items-center justify-center bg-background-secondary p-6">
    <section className="w-full max-w-md rounded-lg border border-border bg-card p-8 shadow-sm">
      <div className="mb-6 flex items-center gap-3 text-lg font-semibold"><Activity />Agent Insight</div>
      <h1 className="text-xl font-semibold">连接观测项目</h1>
      <p className="mt-2 text-sm leading-6 text-foreground-muted">使用部署管理员提供的访问凭据连接项目 <span className="font-mono text-foreground">{projectId}</span>。</p>
      <form onSubmit={event => void submit(event)} className="mt-6 space-y-4">
        <div><label htmlFor="session-token" className="mb-2 block text-sm font-medium">访问凭据</label><Input id="session-token" type="password" autoComplete="off" required value={token} disabled={busy} onChange={event => setToken(event.target.value)} placeholder="粘贴项目访问 Token" /></div>
        {error && <p role="alert" className="break-words rounded-md bg-error-subtle p-3 text-sm text-error">{error}</p>}
        <Button type="submit" className="w-full" disabled={!token || busy}>{busy ? '正在验证…' : '连接项目'}</Button>
      </form>
      <p className="mt-5 text-xs leading-5 text-foreground-muted">凭据只用于当前浏览器会话，不写入地址或本地存储。</p>
      <Link href="/trace" className="mt-5 block text-center text-sm text-foreground-secondary hover:text-primary">返回 Trace</Link>
    </section>
  </main>;
}
