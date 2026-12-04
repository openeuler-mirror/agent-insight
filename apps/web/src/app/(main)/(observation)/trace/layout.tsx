import type { ReactNode } from 'react';
import { TraceListSession } from '@/components/observation/TraceListSession';

export default function TraceLayout({ children }: { children: ReactNode }) {
  return <TraceListSession>{children}</TraceListSession>;
}
