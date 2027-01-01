import * as Popover from '@radix-ui/react-popover';
import { useEffect, useState } from 'react';
import { useLocation, useMatches, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useAuth } from '../shared/api/auth';
import { useSystemSettings } from '../shared/api/system-settings';
import { useTheme } from '../shared/theme/ThemeProvider';
import { getSectionBreadcrumb, pathToSectionId } from '../app/routes/sectionRoutes';
import { useSafeBack } from '../app/routes/useSafeBack';
import { ConfirmDialog } from '../shared/ui/primitives';
import type { SectionId } from '../shared/types/navigation';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', user: '普通用户' };

const STEP_LABELS: Record<string, string> = {
  'document-analysis': '选择标书',
  'bid-analysis': '招标文件解析',
  'outline-generation': '目录生成',
  'global-facts': '全局事实设定',
  'content-edit': '生成正文',
  expand: '扩写改写',
  materials: '项目资料',
  sources: '资料导入',
  analysis: '资料分析',
  outline: '目录生成',
  parameters: '关键参数',
  content: '正文生成',
};

const SETTINGS_TAB_LABELS: Record<string, string> = {
  basic: '基本设置',
  general: '通用',
  'text-model': '文本模型',
  'image-model': '生图模型',
  'file-parser': '文件解析',
  agent: '智能体配置',
  'ai-diagnostics': 'AI 任务诊断',
};

const WORKFLOW_SECTIONS = new Set<SectionId>(['technical-plan', 'existing-plan-expansion', 'feasibility-report']);

interface AppTopbarProps {
  showThemeToggle?: boolean;
  developerMode?: boolean;
  mobileNavOpen?: boolean;
  onOpenMobileNav?: () => void;
}

function AppTopbar({ showThemeToggle = false, developerMode = false, mobileNavOpen = false, onOpenMobileNav }: AppTopbarProps) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { data: systemSettings } = useSystemSettings();
  const location = useLocation();
  const matches = useMatches();
  const params = useParams<{ step?: string; tab?: string }>();
  const safeBack = useSafeBack('/dashboard');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const systemName = systemSettings?.systemName || '易标投标工具箱web版';

  useEffect(() => {
    document.title = systemName;
  }, [systemName]);

  if (!user) return null;

  const name = user.displayName || user.username;
  const initial = (name || '?').trim().charAt(0).toUpperCase();
  const roleLabel = ROLE_LABEL[user.role] ?? user.role;
  const sectionId = (matches[matches.length - 1]?.handle as { sectionId?: SectionId } | undefined)?.sectionId
    ?? pathToSectionId(location.pathname);
  const breadcrumb = getSectionBreadcrumb(sectionId, developerMode);
  // 仅在对应路由下读取 :step / :tab 参数，避免末段正则把无关路径误当成步骤名。
  const stepLabel = WORKFLOW_SECTIONS.has(sectionId) && params.step
    ? STEP_LABELS[params.step]
    : sectionId === 'settings' && params.tab
      ? SETTINGS_TAB_LABELS[params.tab]
      : undefined;
  const canGoBack = ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;

  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-4">
      <div className="flex min-w-0 items-center gap-2">
        {onOpenMobileNav ? (
          <button
            id="mobile-nav-trigger"
            type="button"
            onClick={onOpenMobileNav}
            aria-label="打开主导航"
            aria-controls="app-sidebar"
            aria-expanded={mobileNavOpen}
            title="打开主导航"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] md:hidden"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={safeBack}
          disabled={!canGoBack}
          aria-label="返回上一页"
          title="返回上一页"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1 text-[13px]">
          {breadcrumb.groupLabel ? (
            <>
              <span className="truncate text-ink-secondary">{breadcrumb.groupLabel}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
            </>
          ) : null}
          <span className="truncate font-medium text-ink">{breadcrumb.title}</span>
          {stepLabel ? (
            <>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="truncate text-ink-secondary">{stepLabel}</span>
            </>
          ) : null}
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {showThemeToggle && (
          <button
            type="button"
            className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            onClick={toggleTheme}
            aria-label={theme === 'soc-dark' ? '切换到浅色主题' : '切换到 SOC 深色主题'}
            aria-pressed={theme === 'soc-dark'}
            title={theme === 'soc-dark' ? '切换到浅色主题' : '切换到 SOC 深色主题'}
          >
            <ThemeIcon dark={theme === 'soc-dark'} />
            <span>{theme === 'soc-dark' ? '深色模式' : '浅色模式'}</span>
          </button>
        )}
        <Popover.Root open={userMenuOpen} onOpenChange={setUserMenuOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label="用户菜单"
              className="flex h-8 items-center gap-2 rounded-md px-1.5 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-subtle text-xs font-semibold text-brand" aria-hidden="true">
                {initial}
              </span>
              <span className="hidden flex-col sm:flex">
                <strong className="max-w-[120px] truncate text-[13px] font-medium text-ink">{name}</strong>
                <small className="text-[11px] text-ink-muted">{roleLabel}</small>
              </span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="bottom" align="end" sideOffset={8} className="z-50 w-[220px] rounded-lg border border-line bg-surface-elevated p-2 shadow-lg">
              <div className="border-b border-line px-2 pb-2.5 pt-1">
                <strong className="block truncate text-[13px] font-semibold text-ink">{name}</strong>
                <small className="mt-0.5 block text-xs text-ink-secondary">
                  {roleLabel}{user.department ? ` · ${user.department}` : ''}
                </small>
              </div>
              <button
                type="button"
                onClick={() => { setUserMenuOpen(false); setConfirmOpen(true); }}
                className="mt-2 flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-bg)]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                退出登录
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="确认退出登录？"
        description="退出后需要重新登录才能继续使用。"
        confirmText="退出"
        cancelText="取消"
        onConfirm={() => { logout(); setConfirmOpen(false); }}
        onCancel={() => setConfirmOpen(false)}
      />
    </header>
  );
}

function ThemeIcon({ dark }: { dark: boolean }) {
  return dark ? <Moon className="h-3.5 w-3.5" aria-hidden="true" /> : <Sun className="h-3.5 w-3.5" aria-hidden="true" />;
}

export default AppTopbar;
