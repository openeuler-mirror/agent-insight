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

import { Terminal, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/shared/utils';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';

const frameworkLabels = new Map([
  ['langfuse-langgraph', 'Langfuse-Langgraph'],
  ['opencode', 'OpenCode'],
  ['xiaoo', 'xiaoO'],
  ['jiuwen', 'JiuwenSwarm'],
  ['claude', 'Claude Code'],
  ['claudecode', 'Claude Code'],
  ['hermes', 'Hermes'],
  ['trae', 'Trae IDE'],
  ['actrail', 'AcTrail'],
  ['qwencode', 'Qwen Code'],
  ['qwen-code', 'Qwen Code'],
  ['qwen_code', 'Qwen Code'],
]);

export function TraceSystemTag({ children, icon: Icon, accent }: {
  children: ReactNode; icon: LucideIcon; accent?: boolean;
}) {
  return <span className={cn(
    'inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none',
    accent ? 'bg-primary-subtle text-primary border-primary-border' : 'bg-background-secondary text-foreground-secondary border-border',
  )}>
    <Icon className="size-3 shrink-0" aria-hidden />
    {children}
  </span>;
}

export function TraceFrameworkTag({ framework }: { framework?: string }) {
  const value = framework?.trim();
  return value && <TraceSystemTag icon={Terminal}>{frameworkLabels.get(value.toLowerCase()) ?? evaluationPublicText(value)}</TraceSystemTag>;
}
