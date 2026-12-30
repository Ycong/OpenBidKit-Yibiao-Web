import { useCallback, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useProject } from '../ProjectContext';
import { useToast } from '../../shared/ui';
import { ConfirmDialog } from '../../shared/ui/primitives';
import CreateProjectModal from '../../components/CreateProjectModal';
import { sectionIdToPath } from './sectionRoutes';
import type { SectionId } from '../../shared/types/navigation';

/**
 * 从 SecondaryMenuPage 抽离的全局项目导航守卫（P1）。
 * 侧栏树形菜单一步直达业务页时触发；深链/刷新由 ProjectScopedGuard 兜底。
 */
export interface NavigateToSectionOptions {
  /** 自动跳转场景（如分组路由重定向）用 replace，避免浏览器后退回到分组路径又再次跳转的死循环。 */
  replace?: boolean;
}

export function useProjectNavigationGuard() {
  const { projects, activeProjectId, switchTo, createAndSwitch } = useProject();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [needCreateConfirm, setNeedCreateConfirm] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [pendingSection, setPendingSection] = useState<SectionId>('technical-plan');

  const navigateToSection = useCallback(async (section: SectionId, options?: NavigateToSectionOptions) => {
    const go = (target: SectionId) => navigate(sectionIdToPath(target), { replace: options?.replace });

    if (section === 'technical-plan') {
      const incomplete = [...projects]
        .filter((project) => project.isComplete === false)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
      if (incomplete) {
        if (activeProjectId !== incomplete.id) {
          try {
            await switchTo(incomplete.id);
            showToast(`已切换到未完成的项目 ${incomplete.projectCode}，请继续完成`, 'info');
          } catch (err) {
            showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
            return;
          }
        }
        go('technical-plan');
        return;
      }
      setPendingSection('technical-plan');
      setNeedCreateConfirm(true);
      return;
    }

    if (section === 'duplicate-check' || section === 'rejection-check') {
      if (activeProjectId != null) {
        go(section);
        return;
      }
      const recent = [...projects]
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
      if (recent) {
        try {
          await switchTo(recent.id);
          showToast(`已切换到项目 ${recent.projectCode}`, 'info');
          go(section);
        } catch (err) {
          showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
        return;
      }
      showToast('请先创建或选择一个项目后再进入', 'info');
      return;
    }

    go(section);
  }, [projects, activeProjectId, switchTo, showToast, navigate]);

  const guardDialogs: ReactNode = (
    <>
      <ConfirmDialog
        open={needCreateConfirm}
        title="需要先新建项目"
        description="生成技术方案需要先创建一个项目。是否现在新建？"
        confirmText="新建项目"
        cancelText="取消"
        onConfirm={() => { setNeedCreateConfirm(false); setShowCreate(true); }}
        onCancel={() => setNeedCreateConfirm(false)}
      />
      <CreateProjectModal
        open={showCreate}
        onOpenChange={setShowCreate}
        onCreate={async (name, description) => {
          await createAndSwitch(name, description);
          await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
          setShowCreate(false);
          showToast('项目已创建', 'success');
          navigate(sectionIdToPath(pendingSection));
        }}
        onError={(msg) => showToast(msg, 'error')}
      />
    </>
  );

  return { navigateToSection, guardDialogs };
}
