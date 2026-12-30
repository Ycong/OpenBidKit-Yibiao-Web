import { useEffect, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../shared/api/auth';
import { canAccessSection } from '../../shared/permissions';
import { useToast } from '../../shared/ui';
import type { SectionId } from '../../shared/types/navigation';

/** 模块权限守卫：无权访问时提示并回退仪表盘，避免深链绕过菜单权限。 */
export default function PermissionGuard({ sectionId, children }: { sectionId: SectionId; children: ReactNode }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (!canAccessSection(user?.role, user?.modules, sectionId)) {
      showToast('无权访问该模块', 'error');
      navigate('/dashboard', { replace: true });
    }
  }, [user?.role, user?.modules, sectionId, showToast, navigate]);

  if (!canAccessSection(user?.role, user?.modules, sectionId)) return null;
  return <>{children}</>;
}
