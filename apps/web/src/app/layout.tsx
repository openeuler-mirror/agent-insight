import type { Metadata } from 'next';
import './globals.css';
import { ThemeProvider } from '@/lib/client/theme-context';

export const metadata: Metadata = {
  title: 'Agent Insight',
  description: 'Agent 运行观测与评测',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-CN" suppressHydrationWarning><body><ThemeProvider>{children}</ThemeProvider></body></html>;
}
