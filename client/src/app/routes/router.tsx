import { createBrowserRouter, Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../shared/api/auth';
import App from '../../App';
import LoginPage from '../LoginPage';
import AppProviders from '../providers/AppProviders';
import WorkspaceDatabaseGate from '../WorkspaceDatabaseGate';
import NotFoundPage from './NotFoundPage';
import { getSectionBreadcrumb, safeRedirectPath, SECTION_PATHS } from './sectionRoutes';
import type { SectionId } from '../../shared/types/navigation';

/** Data Router 根布局：负责鉴权重定向、登录后 redirect 回跳与全局 Provider 挂载。 */
function RootLayout() {
  const { user } = useAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  if (!user) {
    if (location.pathname === '/login') return <LoginPage />;
    const redirect = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?redirect=${redirect}`} replace />;
  }

  const redirect = safeRedirectPath(searchParams.get('redirect'));
  if (location.pathname === '/login') {
    return <Navigate to={redirect || '/dashboard'} replace />;
  }

  return (
    <AppProviders>
      <WorkspaceDatabaseGate>
        <Outlet />
      </WorkspaceDatabaseGate>
    </AppProviders>
  );
}

function buildSectionRoutes() {
  const seen = new Set<string>();
  const routes = [] as Array<{
    path: string;
    element: React.ReactNode;
    handle: { sectionId: SectionId; groupLabel?: string; title: string };
  }>;

  for (const [sectionId, template] of Object.entries(SECTION_PATHS) as [SectionId, string][]) {
    const path = template.replace(/^\//, '');
    if (seen.has(path)) continue;
    seen.add(path);
    const breadcrumb = getSectionBreadcrumb(sectionId, false);
    routes.push({
      path,
      element: <App />,
      handle: { sectionId, ...breadcrumb },
    });
  }

  // 模板编辑态独立路由，彻底取代 AppRouter 的 editingTemplateId 内存态。
  routes.push({
    path: 'templates/mine/:templateId/edit',
    element: <App />,
    handle: { sectionId: 'my-templates', groupLabel: '格式管理', title: '编辑模板' },
  });

  return routes;
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootLayout />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'login', element: <LoginPage /> },
      ...buildSectionRoutes(),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
