import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useProject } from '../ProjectContext';
import { useToast } from '../../shared/ui';

/** /projects/:projectId/summary 与 ProjectContext 双向对齐（深链/刷新保持原项目）。 */
export default function ProjectUrlSync() {
  const { projectId } = useParams<{ projectId?: string }>();
  const { projects, activeProjectId, switchTo, resolved } = useProject();
  const { showToast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (!resolved || !projectId || projectId === 'current') return;
    const id = Number(projectId);
    if (!Number.isInteger(id) || !projects.some((project) => project.id === id)) {
      showToast('项目不存在或无权访问', 'error');
      navigate('/dashboard', { replace: true });
      return;
    }
    if (activeProjectId !== id) {
      void switchTo(id).catch((error) => {
        showToast(`切换项目失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      });
    }
  }, [resolved, projectId, projects, activeProjectId, switchTo, showToast, navigate]);

  return null;
}
