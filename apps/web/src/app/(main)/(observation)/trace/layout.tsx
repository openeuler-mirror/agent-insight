import type { ReactNode } from 'react';
import { TraceListSession } from '@/components/modules/observation/TraceListSession';

export default function TraceLayout({ children }: { children: ReactNode }) {
  return <TraceListSession>{children}</TraceListSession>;
}
