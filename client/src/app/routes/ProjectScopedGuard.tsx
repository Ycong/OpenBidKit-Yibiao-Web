import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useProject } from '../ProjectContext';
import { useToast } from '../../shared/ui';
import CreateProjectModal from '../../components/CreateProjectModal';
import type { SectionId } from '../../shared/types/navigation';

const PROJECT_SCOPED_SECTIONS: SectionId[] = ['technical-plan', 'duplicate-check', 'rejection-check'];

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

  if (!scoped || !resolved || activeProjectId != null) return <>{children}</>;

  return (
    <div className="page-stack">
      <section className="panel" style={{ padding: '40px 24px', textAlign: 'center' }}>
        <span className="section-kicker">项目上下文</span>
        <h2 style={{ margin: '8px 0' }}>请先创建或选择一个项目</h2>
        <p className="muted-text" style={{ marginBottom: 24 }}>
          该功能需要绑定具体项目，创建项目后即可继续使用。
        </p>
        <button
          type="button"
          className="primary-action"
          onClick={() => setShowCreate(true)}
          disabled={autoSwitching}
        >
          {autoSwitching ? '正在切换项目…' : '新建项目'}
        </button>
      </section>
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
