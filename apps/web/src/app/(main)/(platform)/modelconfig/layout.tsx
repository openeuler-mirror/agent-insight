import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

export default function ModelConfigLayout({ children }: { children: ReactNode }) {

  return <main className="flex min-w-0 flex-1 flex-col">{children}</main>;
}
