'use client';

import { AtSign } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { FaultTraceNode } from '@/lib/api/fault-trace';

const referencePrefix = '#diagnosis-span-';

export function DiagnosisChatMarkdown({ content, select, nodes }: {
  content: string;
  select(id: string): void;
  nodes: ReadonlyMap<string, FaultTraceNode>;
}) {
  function nodeRef(node: FaultTraceNode) {
    return <button type="button" onClick={() => select(node.id)}
      className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-primary-border bg-card px-1.5 align-middle text-xs text-primary hover:bg-primary-subtle">
      <AtSign size={11} aria-hidden="true" />
      <span className="shrink-0 font-mono font-bold">{node.kind.toUpperCase()}</span>
      <span className="truncate">{node.name}</span>
    </button>;
  }
  const markdown = content.replace(/@\[([^:\]\n]+):([^\]\n]+)\]/g, (reference, id: string, label: string) =>
    nodes.has(id) ? `[${label.replaceAll('[', '\\[')}](${referencePrefix}${encodeURIComponent(id)})` : reference);

  return <div className="break-words text-[13px] leading-relaxed">
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
      h1: ({ children }) => <h3 className="mt-3 mb-1 text-[1.15em] font-bold">{children}</h3>,
      h2: ({ children }) => <h4 className="mt-2 mb-1 text-[1.05em] font-bold">{children}</h4>,
      h3: ({ children }) => <h5 className="mt-2 mb-1 font-bold">{children}</h5>,
      ul: ({ children }) => <ul className="my-1 ml-5 list-disc">{children}</ul>,
      ol: ({ children }) => <ol className="my-1 ml-5 list-decimal">{children}</ol>,
      blockquote: ({ children }) => <blockquote className="my-1 border-l-[3px] border-border px-2 italic text-foreground-secondary">{children}</blockquote>,
      hr: () => <hr className="my-2 border-border" />,
      a({ href, children }) {
        if (href?.startsWith(referencePrefix)) {
          let id: string;
          try { id = decodeURIComponent(href.slice(referencePrefix.length)); } catch { return <>{children}</>; }
          const node = nodes.get(id);
          return node ? nodeRef(node) : <>{children}</>;
        }
        return <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">{children}</a>;
      },
      table: ({ children }) => <div className="overflow-x-auto"><table className="my-1 w-full border-collapse text-xs">{children}</table></div>,
      th: ({ children }) => <th className="border border-border bg-background-secondary px-2 py-1 text-left">{children}</th>,
      td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
      pre: ({ children }) => <pre className="my-1 overflow-auto rounded-md border border-border bg-background-secondary px-3 py-2 leading-relaxed">{children}</pre>,
      code({ children, className }) {
        const value = String(children);
        const node = !className ? nodes.get(value) : undefined;
        if (node) return nodeRef(node);
        return <code className={`rounded-sm bg-background-secondary px-1 font-mono text-[0.88em] ${className ?? ''}`}>{children}</code>;
      },
    }}>{markdown}</ReactMarkdown>
  </div>;
}
