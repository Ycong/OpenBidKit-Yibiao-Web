import * as Tooltip from '@radix-ui/react-tooltip';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../shared/api/auth';
import type { SectionId } from '../shared/types/navigation';
import AppTopbar from './AppTopbar';
import Sidebar from './Sidebar';

interface AppShellProps {
  activeSection: SectionId;
  children: ReactNode;
  developerMode: boolean;
  onSectionChange: (section: SectionId) => void;
}

function AppShell({ activeSection, children, developerMode, onSectionChange }: AppShellProps) {
  const { user, refreshUser } = useAuth();
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);
  const openMobileNav = useCallback(() => setMobileNavOpen(true), []);

  // 权限即时生效：窗口聚焦 + 可见性恢复 + 60s 定时拉 /me 刷新本地用户快照。
  // 仅登录后挂载；静默刷新，失败只在 401/403 时由 refreshUser 内部 logout。
  useEffect(() => {
    if (!user) return;
    const trigger = () => {
      if (document.visibilityState === 'visible') void refreshUser();
    };
    document.addEventListener('visibilitychange', trigger);
    window.addEventListener('focus', trigger);
    const timer = window.setInterval(() => void refreshUser(), 60_000);
    return () => {
      document.removeEventListener('visibilitychange', trigger);
      window.removeEventListener('focus', trigger);
      window.clearInterval(timer);
    };
  }, [user, refreshUser]);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  return (
    <Tooltip.Provider delayDuration={120} skipDelayDuration={80}>
      <div className="app-shell flex h-full w-full overflow-hidden bg-canvas text-ink">
        <Sidebar
          activeSection={activeSection}
          developerMode={developerMode}
          onSectionChange={onSectionChange}
          mobileOpen={mobileNavOpen}
          onMobileClose={closeMobileNav}
        />

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
          <AppTopbar
            showThemeToggle
            developerMode={developerMode}
            mobileNavOpen={mobileNavOpen}
            onOpenMobileNav={openMobileNav}
          />
          <section className="min-h-0 flex-1 overflow-y-auto px-6 py-5" aria-label="主内容">
            {children}
          </section>
        </main>
      </div>
    </Tooltip.Provider>
  );
}

export default AppShell;
