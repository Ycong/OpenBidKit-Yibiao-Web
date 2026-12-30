import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useMatches, useNavigate } from 'react-router-dom';
import AppRouter from './app/AppRouter';
import AppShell from './components/AppShell';
import PermissionGuard from './app/routes/PermissionGuard';
import ProjectScopedGuard from './app/routes/ProjectScopedGuard';
import ProjectUrlSync from './app/routes/ProjectUrlSync';
import { pathToSectionId, sectionIdToPath, type SectionRouteParams } from './app/routes/sectionRoutes';
import { useLeaveBlocker, type LeaveGuard } from './app/routes/useLeaveBlocker';
import type { SectionId } from './shared/types/navigation';

function isDeveloperSection(section: SectionId) {
  return section.startsWith('developer-');
}

interface RouteHandle {
  sectionId?: SectionId;
}

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const matches = useMatches();
  const handle = matches[matches.length - 1]?.handle as RouteHandle | undefined;
  const activeSection = handle?.sectionId ?? pathToSectionId(location.pathname);
  const [developerMode, setDeveloperMode] = useState(false);
  const [developerModeLoaded, setDeveloperModeLoaded] = useState(false);
  const leaveGuardRef = useRef<LeaveGuard | null>(null);

  // 用 Data Router 的 useBlocker 统一拦截站内点击与浏览器后退/前进，替代内存态 leaveGuardRef 判断。
  useLeaveBlocker(leaveGuardRef);

  useEffect(() => {
    let cancelled = false;
    const loadConfig = window.yibiao?.config?.load();
    if (!loadConfig) {
      setDeveloperModeLoaded(true);
      return;
    }
    void loadConfig
      .then((config) => {
        if (!cancelled) setDeveloperMode(Boolean(config?.developer_mode));
      })
      .catch((error) => console.warn('读取开发者模式失败', error))
      .finally(() => {
        if (!cancelled) setDeveloperModeLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // 等配置读取完成后再判断，避免开启开发者模式时在 /developer/* 刷新被异步误踢回仪表盘。
    if (developerModeLoaded && !developerMode && isDeveloperSection(activeSection)) {
      navigate('/dashboard', { replace: true });
    }
  }, [activeSection, developerMode, developerModeLoaded, navigate]);

  const onSectionChange = useCallback((section: SectionId, params?: SectionRouteParams) => {
    navigate(sectionIdToPath(section, params));
  }, [navigate]);

  return (
    <AppShell
      activeSection={activeSection}
      developerMode={developerMode}
      onSectionChange={onSectionChange}
    >
      <PermissionGuard sectionId={activeSection}>
        <ProjectScopedGuard sectionId={activeSection}>
          <ProjectUrlSync />
          <AppRouter
            activeSection={activeSection}
            developerMode={developerMode}
            onDeveloperModeChange={setDeveloperMode}
            onSectionChange={onSectionChange}
            registerLeaveGuard={(guard) => {
              leaveGuardRef.current = guard;
            }}
          />
        </ProjectScopedGuard>
      </PermissionGuard>
    </AppShell>
  );
}

export default App;
