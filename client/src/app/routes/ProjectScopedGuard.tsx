import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FolderPlus } from 'lucide-react';
import { useProject } from '../ProjectContext';
import { useToast } from '../../shared/ui';
import { Button, Card, CardBody, EmptyState } from '../../shared/ui/primitives';
import CreateProjectModal from '../../components/CreateProjectModal';
import type { SectionId } from '../../shared/types/navigation';

/** 需要绑定具体项目的业务模块：深链/刷新直达时由本守卫兜底项目上下文。 */
const PROJECT_SCOPED_SECTIONS: SectionId[] = [
  'project-summary',
  'technical-plan',
  'feasibility-report',
  'existing-plan-expansion',
  'blind-check',
  'duplicate-check',
  'rejection-check',
  'response-deviation-table',
  'dual-layer-pdf',
];

/**
 * 深链/刷新直达业务页时的项目上下文兜底（与 SecondaryMenuPage 的守卫互补）：
 * - 有活跃项目：直接放行；
 * - 有项目但未选：自动切到最近更新的项目；
 * - 无任何项目：展示引导创建卡片，不白屏报错。
 */
export default function ProjectScopedGuard({ sectionId, children }: { sectionId: SectionId; children: ReactNode }) {
  const { projects, activeProjectId, switchTo, createAndSwitch, resolved } = useProject();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const [autoSwitching, setAutoSwitching] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const scoped = PROJECT_SCOPED_SECTIONS.includes(sectionId);

  useEffect(() => {
    if (!scoped || !resolved || activeProjectId != null || projects.length === 0 || autoSwitching) return;
    const recent = [...projects]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
    if (!recent) return;
    setAutoSwitching(true);
    void switchTo(recent.id)
      .then(() => showToast(`已切换到项目 ${recent.projectCode}`, 'info'))
      .catch((err) => showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error'))
      .finally(() => setAutoSwitching(false));
  }, [scoped, resolved, activeProjectId, projects, switchTo, showToast, autoSwitching]);

  if (!scoped || (resolved && activeProjectId != null)) return <>{children}</>;

  if (!resolved) {
    return (
      <Card>
        <CardBody className="py-10 text-center text-sm text-ink-secondary">正在读取当前项目…</CardBody>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardBody className="py-10">
          <EmptyState
            icon={<FolderPlus className="h-5 w-5" aria-hidden="true" />}
            title="请先创建或选择一个项目"
            description="该功能需要绑定具体项目，创建项目后即可继续使用。"
            action={(
              <Button onClick={() => setShowCreate(true)} disabled={autoSwitching}>
                {autoSwitching ? '正在切换项目…' : '新建项目'}
              </Button>
            )}
          />
        </CardBody>
      </Card>
      <CreateProjectModal
        open={showCreate}
        onOpenChange={setShowCreate}
        onCreate={async (name, description) => {
          await createAndSwitch(name, description);
          await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
          setShowCreate(false);
          showToast('项目已创建', 'success');
        }}
        onError={(msg) => showToast(msg, 'error')}
      />
    </div>
  );
}
