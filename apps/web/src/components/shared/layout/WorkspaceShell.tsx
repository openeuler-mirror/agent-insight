'use client';

import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import { monitorAccountSession } from '@/lib/api/modules/project-auth/account-session';
import { expiredLoginPath } from '@/lib/api/modules/project-auth/login';
import { cn } from '@/lib/shared/utils';
import { WorkspaceNavigation } from './WorkspaceNavigation';

const preference = 'sidebar_collapsed';

const SidebarToggle = createContext<ReactNode>(null);

export function WorkspaceTopBar({ title, actions, titleClassName, fallback = false }: {
  title?: ReactNode; actions?: ReactNode; titleClassName?: string; fallback?: boolean;
}) {
  const toggle = useContext(SidebarToggle);
  return <header data-workspace-topbar={fallback ? 'fallback' : 'page'} className="sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card px-6 py-2">
    {toggle}
    {title && <h1 className={cn('mr-auto text-sm font-semibold', titleClassName)}>{title}</h1>}
    {actions}
  </header>;
}

export function WorkspaceShell({ children, projectId, session }: {
  children: ReactNode; projectId: string; session: 'account' | 'project' | 'guest';
}) {
  const pathname = usePathname();
  const { t } = useI18n();
  const [leaving, setLeaving] = useState(false);
  const passwordPage = pathname === '/config/password';
  useEffect(() => {
    // Anonymous previews and one-time password setup do not have an account cookie.
    if (session === 'guest' && !passwordPage) return;
    const monitor = monitorAccountSession(window, () => {
      const login = expiredLoginPath(window.location);
      if (!login) return;
      setLeaving(true);
      window.location.replace(login);
    }, fetch, session === 'account');
    return monitor.stop;
  }, [session, passwordPage]);

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try { setCollapsed(localStorage.getItem(preference) === 'true'); } catch {}
  }, []);

  useEffect(() => { setMobileOpen(false); }, [pathname]);

  const optimization = pathname.startsWith('/skill-opt/');
  const [expandedWorkspace, setExpandedWorkspace] = useState(false);
  const minimized = optimization ? !expandedWorkspace : collapsed;
  const desktopLabel = t(minimized ? 'nav.expandSidebar' : 'nav.collapseSidebar');
  const mobileLabel = t(mobileOpen ? 'nav.collapseSidebar' : 'nav.expandSidebar');
  const DesktopIcon = minimized ? PanelLeftOpen : PanelLeftClose;
  const MobileIcon = mobileOpen ? PanelLeftClose : PanelLeftOpen;
  const toggleStyle = 'size-7 shrink-0 items-center justify-center rounded-md text-foreground-secondary hover:bg-background-secondary focus-visible:ring-2 focus-visible:ring-ring';

  function toggleDesktop() {
    if (optimization) {
      setExpandedWorkspace(value => !value);
      return;
    }
    const value = !collapsed;
    setCollapsed(value);
    try { localStorage.setItem(preference, String(value)); } catch {}
  }

  const toggle = <>
    <button type="button" className={`${toggleStyle} hidden md:inline-flex`} aria-label={desktopLabel} title={desktopLabel}
      aria-expanded={!minimized} aria-controls="workspace-sidebar" onClick={toggleDesktop}><DesktopIcon size={16} /></button>
    <button type="button" className={`${toggleStyle} inline-flex md:hidden`} aria-label={mobileLabel} title={mobileLabel}
      aria-expanded={mobileOpen} aria-controls="workspace-sidebar" onClick={() => setMobileOpen(open => !open)}><MobileIcon size={16} /></button>
  </>;

  if (leaving) return null;
  return <SidebarToggle.Provider value={toggle}>
    <div className="workspace-shell">
      <div className="workspace-sidebar-slot" data-mobile-open={mobileOpen}>
        <WorkspaceNavigation projectId={projectId} isCollapsed={minimized && !mobileOpen}
          expandRail={optimization && minimized && !mobileOpen ? toggleDesktop : undefined} />
      </div>
      <div className="workspace-content">
        <WorkspaceTopBar fallback />
        {children}
      </div>
    </div>
  </SidebarToggle.Provider>;
}
