// 项目汇总页（只读）：仪表盘「查看」已完成全流程项目时进入。
// 复用 useTechnicalPlanWorkflow() 渲染招标文件解析 / 全局事实 / 技术方案正文三块只读内容。
import { useParams } from 'react-router-dom';
import { useProject } from '../../../app/ProjectContext';
import { MarkdownRenderer } from '../../../shared/ui';
import { Button, Card, CardBody, CardHeader, PageHeader, Skeleton } from '../../../shared/ui/primitives';
import { useTechnicalPlanWorkflow } from '../../technical-plan/hooks/useTechnicalPlanWorkflow';
import type { SectionId } from '../../../shared/types/navigation';
import type { OutlineItem } from '../../../shared/types';

interface ProjectSummaryPageProps {
  onSectionChange: (section: SectionId, params?: { projectId?: string | number }) => void;
}

function OutlineNode({ item, depth }: { item: OutlineItem; depth: number }) {
  const hasChildren = !!item.children?.length;
  return (
    <div className="border-l border-line pl-4" style={{ marginLeft: depth > 1 ? (depth - 1) * 12 : 0 }}>
      <strong className="block text-[15px] font-semibold text-ink">{item.title}</strong>
      {!hasChildren && item.content?.trim() && (
        <div className="yb-paper-scope mt-2 rounded-lg border border-line p-4 text-[13.5px] leading-[1.6]">
          <MarkdownRenderer>{item.content ?? ''}</MarkdownRenderer>
        </div>
      )}
      {hasChildren && item.children!.map((child) => (
        <OutlineNode key={child.id} item={child} depth={depth + 1} />
      ))}
    </div>
  );
}

function SummarySkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function ProjectSummaryContent({ onSectionChange }: ProjectSummaryPageProps) {
  const { hydrated, state } = useTechnicalPlanWorkflow();

  if (!hydrated) return <SummarySkeleton />;

  const bidItems = Object.values(state.bidAnalysisTasks || {}).filter((task) => task.content?.trim());
  const outline = state.outlineData?.outline || [];
  const projectName = state.outlineData?.project_name || '技术方案';

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={projectName}
        subtitle="已完成标书生成全流程，以下为核心内容。如需修改大纲/正文或重新选模板导出，可进入技术方案编辑。"
        actions={(
          <>
            <Button variant="outline" onClick={() => onSectionChange('dashboard')}>返回仪表盘</Button>
            <Button onClick={() => onSectionChange('technical-plan')}>进入技术方案编辑</Button>
          </>
        )}
      />

      <Card>
        <CardHeader title="招标文件解析（核心信息）" />
        <CardBody className="flex flex-col gap-4">
          {state.projectOverview?.trim() ? (
            <div>
              <h4 className="mb-1.5 text-[13px] font-semibold text-ink-secondary">项目概述</h4>
              <div className="yb-paper-scope rounded-lg border border-line p-4 text-[13.5px] leading-[1.6]">
                <MarkdownRenderer>{state.projectOverview}</MarkdownRenderer>
              </div>
            </div>
          ) : null}
          {state.techRequirements?.trim() ? (
            <div>
              <h4 className="mb-1.5 text-[13px] font-semibold text-ink-secondary">技术要求</h4>
              <div className="yb-paper-scope rounded-lg border border-line p-4 text-[13.5px] leading-[1.6]">
                <MarkdownRenderer>{state.techRequirements}</MarkdownRenderer>
              </div>
            </div>
          ) : null}
          {bidItems.length > 0 ? (
            <div>
              <h4 className="mb-1.5 text-[13px] font-semibold text-ink-secondary">核心解析项</h4>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {bidItems.map((item) => (
                  <div key={item.id} className="yb-paper-scope rounded-lg border border-line p-4">
                    <strong className="text-sm font-semibold">{item.label}</strong>
                    <div className="mt-2 text-[13px] leading-[1.6]">
                      <MarkdownRenderer>{item.content}</MarkdownRenderer>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {!state.projectOverview?.trim() && !state.techRequirements?.trim() && bidItems.length === 0 && (
            <p className="text-[13px] text-ink-muted">暂无招标文件解析数据</p>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="全局事实设定" />
        <CardBody className="flex flex-col gap-4">
          {state.globalFacts.length > 0 ? state.globalFacts.map((group) => (
            <div key={group.id}>
              <h4 className="mb-1.5 text-[13px] font-semibold text-ink-secondary">{group.title}</h4>
              <div className="yb-paper-scope rounded-lg border border-line p-4 text-[13.5px] leading-[1.6]">
                <MarkdownRenderer>{group.content}</MarkdownRenderer>
              </div>
            </div>
          )) : <p className="text-[13px] text-ink-muted">暂无全局事实设定</p>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="技术方案正文" />
        <CardBody className="flex flex-col gap-4">
          {outline.length > 0 ? outline.map((node) => <OutlineNode key={node.id} item={node} depth={1} />)
            : <p className="text-[13px] text-ink-muted">暂无技术方案正文</p>}
        </CardBody>
      </Card>
    </div>
  );
}

export default function ProjectSummaryPage({ onSectionChange }: ProjectSummaryPageProps) {
  const { projectId } = useParams<{ projectId?: string }>();
  const { resolved, activeProjectId } = useProject();
  const requestedId = projectId && projectId !== 'current' ? Number(projectId) : null;
  const requestedIdValid = requestedId == null || Number.isInteger(requestedId);
  // ProjectUrlSync 会在深链项目与活跃项目不一致时切换项目；等切换落地后再挂载读取。
  const ready = resolved
    && activeProjectId != null
    && requestedIdValid
    && (requestedId == null || activeProjectId === requestedId);

  if (!ready) return <SummarySkeleton />;

  return <ProjectSummaryContent key={activeProjectId} onSectionChange={onSectionChange} />;
}
