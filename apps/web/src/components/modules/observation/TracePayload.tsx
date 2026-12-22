'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { useTheme } from '@/lib/shared/client/theme-context';
import { spanPayloadText } from '@/lib/modules/observation/trace-detail';
import { TRACE_INLINE_PREVIEW_CHARS, truncateForPreview } from '@/lib/modules/observation/trace-text-preview';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { cn } from '@/lib/shared/utils';
import { SmartViewer } from './SmartViewer';

export const tracePayloadDialogClass = 'fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto overscroll-contain rounded-lg border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/50';

export function TraceCopy({ value, label }: { value: string; label?: string }) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState<'copied' | 'failed'>();
  async function copy() {
    try {
      await copyTraceText(value);
      setFeedback('copied');
    } catch {
      setFeedback('failed');
    }
  }
  return <span className="inline-flex min-w-0 items-center gap-1">
    <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" title={label ?? t('traceTree.copy')}
      aria-label={label ?? t('traceTree.copy')} onClick={() => void copy()}>
      <Copy className="size-3" aria-hidden />{feedback === 'copied' && t('traceTree.copied')}
    </Button>
    {feedback === 'failed' && <span role="alert" className="text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</span>}
  </span>;
}

export function TraceSectionTitle({ children }: { children: ReactNode }) {
  return <div style={{
    fontSize: '0.625rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em',
    color: 'var(--foreground-muted)', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.375rem',
  }}>{children}</div>;
}

export function TracePayload({ title, value, modalTitle, previewHeight = 180 }: {
  title: string;
  value: unknown;
  modalTitle?: string;
  previewHeight?: number;
}) {
  const { t, localeTag } = useI18n();
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const raw = spanPayloadText(value);
  const trimmed = raw.trim();
  const preview = truncateForPreview(trimmed, TRACE_INLINE_PREVIEW_CHARS);

  async function copy(text: string) {
    try {
      await copyTraceText(text);
      setCopied(true); setCopyFailed(false);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopyFailed(true); }
  }

  return <section className="min-w-0">
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.375rem' }}>
      <TraceSectionTitle>{title}</TraceSectionTitle>
      {trimmed && <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
        <button type="button" onClick={() => void copy(trimmed)} title={t('traceTree.copy')}
          style={{ fontSize: '0.5625rem', color: copied ? 'var(--primary)' : 'var(--foreground-muted)', background: 'none',
            border: 'none', cursor: 'pointer', padding: '0 0 0.375rem', fontWeight: 500 }}>
          {copied ? '✓ ' + t('traceTree.copied') : '⧉ ' + t('traceTree.copy')}
        </button>
        <button type="button" onClick={() => setOpened(true)}
          style={{ fontSize: '0.5625rem', color: 'var(--primary)', background: 'none', border: 'none', cursor: 'pointer', padding: '0 0 0.375rem' }}>
          {t('traceTree.viewAll')} ›
        </button>
      </div>}
    </div>
    {copyFailed && <span role="alert" className="text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</span>}
    {trimmed ? <div tabIndex={0} className="overscroll-contain" style={{
      background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6, maxHeight: previewHeight, overflow: 'auto', position: 'relative',
    }}>
      <SmartViewer text={preview.text} toolbar={false} maxHeight="none" theme="light" unescape={false} className="sv-inline sv-compact" />
    </div> : <p className="text-xs italic text-foreground-muted">{t('traceTree.empty')}</p>}
    {preview.truncated && <p className="mt-1 text-[9px] text-foreground-muted">
      {t('traceTree.previewTruncatedViewAll', { n: preview.totalChars.toLocaleString(localeTag) })}
    </p>}
    {opened && <TraceContentModal title={modalTitle ?? title} raw={raw} onClose={() => { setOpened(false); setCopyFailed(false); }} />}
  </section>;
}

export function TraceContentModal({ title, raw, onClose }: { title: string; raw: string; onClose(): void }) {
  const { t, localeTag } = useI18n();
  const { theme } = useTheme();
  const dialog = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function copy() {
    try {
      await copyTraceText(raw);
      setCopied(true); setCopyFailed(false);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopyFailed(true); }
  }

  return <dialog ref={dialog} aria-label={title}
    className={cn(tracePayloadDialogClass, 'max-h-[88vh] max-w-[800px] p-0 open:flex open:flex-col')}
    onClose={onClose}>
    <header className="flex shrink-0 items-center gap-3 border-b border-border p-4">
      <h4 className="min-w-0 flex-1 break-words text-sm font-semibold">{title}</h4>
      <span className="text-xs tabular-nums text-foreground-muted">{t('traceTree.chars', { n: raw.length.toLocaleString(localeTag) })}</span>
      <Button variant={copied ? 'default' : 'outline'} size="sm" className="h-7 text-xs" onClick={() => void copy()}>
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}{t(copied ? 'traceTree.copied' : 'traceTree.copy')}
      </Button>
      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => dialog.current?.close()}>{t('traceTree.close')}</Button>
    </header>
    {copyFailed && <span role="alert" className="p-2 text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</span>}
    <div tabIndex={0} className="min-h-0 flex-1 overflow-auto">
      <SmartViewer text={raw} toolbar={false} maxHeight="none" theme={theme} fullContent />
    </div>
  </dialog>;
}
