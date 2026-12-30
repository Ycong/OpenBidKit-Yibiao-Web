import { useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import type { AppMenuItem, AppSubMenuItem, SectionId } from '../types/navigation';
import { useToast } from './ToastProvider';
import { useProjectNavigationGuard } from '../../app/routes/useProjectNavigationGuard';
import { useRemoteContentUnread } from '../api/useRemoteContentUnread';
import { Badge, Card, CardBody, PageHeader } from './primitives';
import { pageShell } from './patterns';

interface SecondaryMenuPageProps {
  menuItem: AppMenuItem;
  onNavigate: (section: SectionId) => void;
}

/** 分组路由兼容层：自动跳转首个可进入的子项，避免停留在旧二级菜单中转页（P4）。 */
function SecondaryMenuPage({ menuItem }: SecondaryMenuPageProps) {
  const children = menuItem.children ?? [];
  const { showToast } = useToast();
  const { noticeUnread, changelogUnread } = useRemoteContentUnread(menuItem.id === 'service-center');
  const { navigateToSection, guardDialogs } = useProjectNavigationGuard();

  const firstNavigable = children.find((item) => !item.notice);
  useEffect(() => {
    // 用 replace 跳转，避免「直达分组路径 → 自动跳子页 → 后退回分组路径 → 再跳子页」的死循环。
    if (firstNavigable) void navigateToSection(firstNavigable.id, { replace: true });
  }, [firstNavigable?.id, navigateToSection]);

  const handleItemClick = (item: AppSubMenuItem) => {
    if (item.notice) {
      showToast(item.notice.message, 'info', {
        duration: 7000,
        actions: item.notice.externalUrl ? [
          {
            label: item.notice.actionLabel || '打开链接',
            variant: 'primary',
            onClick: () => openExternalUrl(item.notice?.externalUrl || ''),
          },
        ] : undefined,
      });
      return;
    }

    void navigateToSection(item.id);
  };

  return (
    <div className={pageShell}>
      <PageHeader title={menuItem.label} subtitle={menuItem.description} />
      <Card>
        <CardBody className="flex flex-col gap-2">
          {children.length ? (
            children.map((item) => {
              const hasUnread = (item.id === 'notices' && noticeUnread) || (item.id === 'changelogs' && changelogUnread);
              return (
                <button
                  key={item.id}
                  type="button"
                  className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface px-4 py-3 text-left transition-colors hover:bg-surface-subtle"
                  onClick={() => handleItemClick(item)}
                >
                  <span className="flex flex-col gap-0.5">
                    <span className="flex items-center gap-2 text-[13px] font-medium text-ink">
                      {item.label}
                      {hasUnread ? <Badge tone="info">未读</Badge> : null}
                    </span>
                    {item.description ? <span className="text-xs text-ink-secondary">{item.description}</span> : null}
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              );
            })
          ) : (
            <div className="flex flex-col items-center gap-1 py-10 text-center">
              <strong className="text-sm font-semibold text-ink">暂无二级入口</strong>
              <span className="text-xs text-ink-secondary">当前一级菜单还没有配置可进入的子功能。</span>
            </div>
          )}
        </CardBody>
      </Card>
      {guardDialogs}
    </div>
  );
}

async function openExternalUrl(url: string) {
  if (!url) return;

  if (window.yibiao?.openExternal) {
    await window.yibiao.openExternal(url);
    return;
  }

  window.open(url, '_blank', 'noopener,noreferrer');
}

export default SecondaryMenuPage;
