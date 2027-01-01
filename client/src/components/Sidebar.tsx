import * as Popover from '@radix-ui/react-popover';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { useEffect, useMemo, useState, type ComponentType, type SVGProps } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bell, BookOpen, Building2, Calculator, Check, ChevronDown, ChevronRight,
  ClipboardCheck, Copy, EyeOff, FilePlus2, FileQuestion, FileText, Files, FlaskConical,
  FolderKanban, History, Image, LayoutDashboard, Library, LifeBuoy, Package,
  PanelLeftClose, PanelLeftOpen, Plus, Puzzle, ScanText, Search, Settings2, ShieldAlert,
  ShieldCheck, Table2, Terminal, Users, Wrench, X,
} from 'lucide-react';
import { useAuth } from '../shared/api/auth';
import { useSystemSettings } from '../shared/api/system-settings';
import { useRemoteContentUnread } from '../shared/api/useRemoteContentUnread';
import { useToast } from '../shared/ui';
import { useProject } from '../app/ProjectContext';
import { useProjectNavigationGuard } from '../app/routes/useProjectNavigationGuard';
import { getAppMenuItems, getParentMenuItemBySection } from '../app/menuConfig';
import { deleteProject, type Project } from '../shared/api/projects';
import { cn } from '../shared/lib/cn';
import BlockCreateProjectDialog from './BlockCreateProjectDialog';
import CreateProjectModal from './CreateProjectModal';
import logoUrl from '../../assets/icon_256.png';
import type { AppMenuItem, AppSubMenuItem, SectionId } from '../shared/types/navigation';

const COLLAPSE_KEY = 'yibiao_sidebar_collapsed';
const MOBILE_NAV_QUERY = '(max-width: 767px)';

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  ));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);

  return matches;
}

const navigationIcons: Record<SectionId, IconComponent> = {
  dashboard: LayoutDashboard,
  'project-summary': FolderKanban,
  'not-found': FileQuestion,
  'bid-generation': Files,
  'technical-plan': FileText,
  'feasibility-report': FileText,
  'existing-plan-expansion': FilePlus2,
  'business-bid': Calculator,
  'response-deviation-table': Table2,
  'dual-layer-pdf': ScanText,
  'knowledge-base': Library,
  'document-knowledge-base': BookOpen,
  'image-knowledge-base': Image,
  'credential-library': ShieldCheck,
  'tool-asset-library': Wrench,
  'company-qualification-library': Building2,
  'personnel-qualification-library': Users,
  'bid-check': ClipboardCheck,
  'duplicate-check': Copy,
  'rejection-check': ShieldAlert,
  'blind-check': EyeOff,
  'template-settings': Files,
  'my-templates': Files,
  'new-template': FilePlus2,
  'export-format': FilePlus2,
  'developer-test': FlaskConical,
  'developer-multimodal-test': FlaskConical,
  'developer-layout-budget-test': FlaskConical,
  'developer-json-test': FlaskConical,
  'developer-prompt-lab': FlaskConical,
  'developer-parser-sandbox': FlaskConical,
  'developer-export-preview': FlaskConical,
  'developer-expansion-replace-test': FlaskConical,
  'developer-opencode-agent-test': FlaskConical,
  settings: Settings2,
  'service-center': LifeBuoy,
  notices: Bell,
  changelogs: History,
  'featured-resources': Package,
  'plugin-guide': Puzzle,
  'user-management': Users,
  'prompt-management': Terminal,
};

interface SidebarProps {
  activeSection: SectionId;
  developerMode: boolean;
  onSectionChange: (section: SectionId) => void;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === 'true';
  } catch {
    return false;
  }
}

async function openExternalUrl(url: string) {
  if (!url) return;
  if (window.yibiao?.openExternal) {
    await window.yibiao.openExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function Sidebar({ activeSection, developerMode, onSectionChange, mobileOpen = false, onMobileClose }: SidebarProps) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const isMobileViewport = useMediaQuery(MOBILE_NAV_QUERY);
  const compact = collapsed && !isMobileViewport;
  const { showToast } = useToast();
  const { user } = useAuth();
  const { data: systemSettings } = useSystemSettings();
  const { noticeUnread, changelogUnread } = useRemoteContentUnread();
  const { navigateToSection, guardDialogs } = useProjectNavigationGuard();
  const menuItems = getAppMenuItems(developerMode, user?.role, user?.modules);
  const activeParent = getParentMenuItemBySection(activeSection, developerMode);
  const systemName = systemSettings?.systemName || '易标投标工具箱web版';
  const logoSrc = systemSettings?.logoDataUrl || logoUrl;

  const [expandedGroups, setExpandedGroups] = useState<Set<SectionId>>(() => {
    const initial = activeParent?.id ? [activeParent.id] : [];
    return new Set(initial);
  });

  useEffect(() => {
    if (!activeParent?.id) return;
    setExpandedGroups((prev) => prev.has(activeParent.id!) ? prev : new Set([...prev, activeParent.id!]));
  }, [activeParent?.id]);

  useEffect(() => {
    if (!isMobileViewport && mobileOpen) onMobileClose?.();
  }, [isMobileViewport, mobileOpen, onMobileClose]);

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      const next = !value;
      try { window.localStorage.setItem(COLLAPSE_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const closeMobileNav = () => {
    if (isMobileViewport && mobileOpen) onMobileClose?.();
  };

  const toggleGroup = (id: SectionId) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showNotice = (notice: NonNullable<AppMenuItem['notice']>) => {
    showToast(notice.message, 'info', {
      duration: 7000,
      actions: notice.externalUrl ? [
        {
          label: notice.actionLabel || '打开链接',
          variant: 'primary',
          onClick: () => void openExternalUrl(notice.externalUrl || ''),
        },
      ] : undefined,
    });
  };

  const handleNavigate = (section: SectionId, notice?: AppMenuItem['notice']) => {
    if (notice) {
      showNotice(notice);
      closeMobileNav();
      return;
    }
    closeMobileNav();
    void navigateToSection(section);
  };

  const hasUnread = (id: SectionId) => id === 'service-center' && (noticeUnread || changelogUnread);

  const subItemButton = (child: AppSubMenuItem, compact = false) => {
    const Icon = navigationIcons[child.id];
    const isActive = child.id === activeSection;
    return (
      <button
        key={child.id}
        type="button"
        onClick={() => handleNavigate(child.id, child.notice)}
        aria-current={isActive ? 'page' : undefined}
        title={compact ? child.label : undefined}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-md text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          compact ? 'h-8 px-2' : 'h-9 pl-3 pr-2.5',
          isActive ? 'bg-brand-subtle font-medium text-brand' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[13px]">{child.label}</span>
        {child.notice ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-info)]" aria-hidden="true" /> : null}
      </button>
    );
  };

  const content = (
    <>
      <div className={cn('flex h-[52px] shrink-0 items-center border-b border-line', compact ? 'justify-center px-2' : 'gap-2.5 px-4')}>
        <img src={logoSrc} alt="" className="h-7 w-7 shrink-0 rounded-md object-contain" />
        {!compact ? <strong className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{systemName}</strong> : null}
        {isMobileViewport ? (
          <RadixDialog.Close asChild>
            <button
              type="button"
              aria-label="关闭主导航"
              className="-mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </RadixDialog.Close>
        ) : null}
      </div>

      <div className={cn('shrink-0 border-b border-line', compact ? 'p-2' : 'px-3 py-3')}>
        <ProjectSwitcher
          collapsed={compact}
          mobile={isMobileViewport}
          onSectionChange={(section) => {
            closeMobileNav();
            onSectionChange(section);
          }}
        />
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-3" aria-label="主菜单">
        <div className="flex flex-col gap-1">
          {menuItems.map((item) => {
            const Icon = navigationIcons[item.id];
            const children = item.children ?? [];
            const isGroupActive = item.id === activeSection || activeParent?.id === item.id;
            const expanded = expandedGroups.has(item.id);

            if (compact) {
              if (children.length === 0) {
                return (
                  <Tooltip.Root key={item.id} delayDuration={120}>
                    <Tooltip.Trigger asChild>
                      <button
                        type="button"
                        onClick={() => handleNavigate(item.id, item.notice)}
                        aria-label={item.label}
                        aria-current={isGroupActive ? 'page' : undefined}
                        className={cn(
                          'flex h-9 w-9 items-center justify-center rounded-md transition-colors',
                          isGroupActive ? 'bg-brand-subtle text-brand' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
                        )}
                      >
                        <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                      </button>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content side="right" sideOffset={8} className="rounded-md border border-line bg-surface-elevated px-2.5 py-1.5 text-xs text-ink shadow-lg">
                        {item.label}
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                );
              }
              return (
                <Popover.Root key={item.id}>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      aria-label={item.label}
                      className={cn(
                        'flex h-9 w-9 items-center justify-center rounded-md transition-colors',
                        isGroupActive ? 'bg-brand-subtle text-brand' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
                      )}
                    >
                      <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content side="right" align="start" sideOffset={8} className="z-50 w-[220px] rounded-lg border border-line bg-surface-elevated p-2 shadow-lg">
                      <div className="px-2 py-1.5 text-xs font-semibold text-ink-secondary">{item.label}</div>
                      <div className="flex flex-col gap-0.5">{children.map((child) => subItemButton(child, true))}</div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              );
            }

            if (children.length === 0) {
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigate(item.id, item.notice)}
                  aria-label={item.label}
                  aria-current={isGroupActive ? 'page' : undefined}
                  className={cn(
                    'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    isGroupActive ? 'bg-brand-subtle font-medium text-brand' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{item.label}</span>
                  {hasUnread(item.id) ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" aria-label="有未读内容" /> : null}
                </button>
              );
            }

            return (
              <div key={item.id} className="flex flex-col">
                <button
                  type="button"
                  onClick={() => toggleGroup(item.id)}
                  aria-expanded={expanded}
                  className={cn(
                    'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors',
                    isGroupActive ? 'text-ink' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {hasUnread(item.id) ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" aria-label="有未读内容" /> : null}
                  {expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />}
                </button>
                {expanded ? (
                  <div className="ml-3.5 mt-0.5 flex flex-col gap-0.5 border-l border-line pl-2">
                    {children.map((child) => subItemButton(child))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </nav>

      <div className={cn('shrink-0 border-t border-line py-2', compact ? 'flex flex-col items-center gap-1 px-2' : 'px-2')}>
        <button
          type="button"
          onClick={() => {
            closeMobileNav();
            void navigateToSection('settings');
          }}
          aria-label="设置"
          title={compact ? '设置' : undefined}
          aria-current={activeSection === 'settings' ? 'page' : undefined}
          className={cn(
            'flex h-9 items-center gap-2.5 rounded-md text-left text-[13px] font-medium transition-colors',
            compact ? 'w-9 justify-center' : 'w-full px-2.5',
            activeSection === 'settings' ? 'bg-brand-subtle text-brand' : 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
          )}
        >
          <Settings2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {!compact ? <span className="truncate">系统设置</span> : null}
        </button>
        {!isMobileViewport ? (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={compact ? '展开菜单' : '收起菜单'}
            title={compact ? '展开菜单' : '收起菜单'}
            className={cn(
              'flex h-9 items-center gap-2.5 rounded-md text-left text-[13px] text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink',
              compact ? 'w-9 justify-center' : 'w-full px-2.5',
            )}
          >
            {compact ? <PanelLeftOpen className="h-4 w-4" aria-hidden="true" /> : (
              <>
                <PanelLeftClose className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>收起侧栏</span>
              </>
            )}
          </button>
        ) : null}
      </div>
      {guardDialogs}
    </>
  );

  if (isMobileViewport) {
    return (
      <RadixDialog.Root open={mobileOpen} onOpenChange={(open) => { if (!open) onMobileClose?.(); }}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <RadixDialog.Content
            id="app-sidebar"
            aria-modal="true"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!isMobileViewport) return;
              document.getElementById('mobile-nav-trigger')?.focus();
            }}
            className="fixed inset-y-0 left-0 z-50 flex w-[264px] max-w-[85vw] flex-col border-r border-line bg-surface shadow-lg focus:outline-none"
          >
            <RadixDialog.Title className="sr-only">主导航</RadixDialog.Title>
            <RadixDialog.Description className="sr-only">系统主导航与项目切换</RadixDialog.Description>
            {content}
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    );
  }

  return (
    <aside
      id="app-sidebar"
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-150',
        compact ? 'w-[60px]' : 'w-[240px]',
      )}
      aria-label="主导航"
    >
      {content}
    </aside>
  );
}

function ProjectSwitcher({ collapsed, mobile = false, onSectionChange }: { collapsed: boolean; mobile?: boolean; onSectionChange: (section: SectionId) => void }) {
  const { projects, activeProject, activeProjectId, switchTo, createAndSwitch, resolved } = useProject();
  const { user } = useAuth();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [blockProject, setBlockProject] = useState<Project | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q) || p.projectCode.toLowerCase().includes(q));
  }, [projects, keyword]);

  const firstIncomplete = () => [...projects]
    .filter((p) => p.isComplete === false)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0] ?? null;

  const performCreate = async (name: string, description?: string) => {
    setBusy(true);
    try {
      await createAndSwitch(name, description);
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      showToast('项目已创建', 'success');
      setOpen(false);
      setShowCreate(false);
      onSectionChange('technical-plan');
    } catch (err) {
      const ex = err as { response?: { status?: number; data?: { conflictingProjectCode?: string } } };
      if (ex.response?.status === 409 && ex.response.data?.conflictingProjectCode) {
        const conflicting = projects.find((p) => p.projectCode === ex.response!.data!.conflictingProjectCode);
        if (conflicting) {
          setOpen(false);
          setShowCreate(false);
          setBlockProject(conflicting);
          return;
        }
      }
      showToast(`创建失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = () => {
    if (user?.role !== 'admin') {
      const incomplete = firstIncomplete();
      if (incomplete) {
        setOpen(false);
        setBlockProject(incomplete);
        return;
      }
    }
    setShowCreate(true);
  };

  const handleBlockContinue = async () => {
    if (!blockProject) return;
    try {
      await switchTo(blockProject.id);
      setBlockProject(null);
      onSectionChange('technical-plan');
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleBlockDelete = async () => {
    if (!blockProject) return;
    setBlockBusy(true);
    try {
      await deleteProject(blockProject.id);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      setBlockProject(null);
      showToast('已删除未完成项目，可继续新建', 'success');
      setShowCreate(true);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBlockBusy(false);
    }
  };

  const handleSwitch = async (id: number) => {
    if (id === activeProjectId) {
      setOpen(false);
      return;
    }
    setBusy(true);
    try {
      await switchTo(id);
      setOpen(false);
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) setKeyword(''); }}>
        <Popover.Trigger asChild>
          <button
            type="button"
            disabled={!resolved || busy}
            aria-label="切换项目"
            title={activeProject ? `${activeProject.name} · ${activeProject.projectCode}` : '选择项目'}
            className={cn(
              'flex w-full items-center rounded-md border border-line-strong bg-control text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50',
              collapsed ? 'h-9 justify-center px-0' : 'h-11 gap-2 px-2.5',
            )}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-brand-subtle text-brand">
              <FolderKanban className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            {!collapsed ? (
              <>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-[13px] font-medium text-ink">
                    {!resolved ? '加载中…' : activeProject ? activeProject.name : '选择项目'}
                  </strong>
                  {activeProject ? (
                    <small className="block truncate text-[11px] text-ink-muted tabular-nums">
                      {activeProject.projectCode} · {activeProject.isComplete ? '已完成' : '进行中'}
                    </small>
                  ) : null}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              </>
            ) : null}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side={mobile ? 'bottom' : 'right'}
            align="start"
            sideOffset={8}
            collisionPadding={12}
            className={cn('z-50 flex max-h-[420px] flex-col rounded-lg border border-line bg-surface-elevated p-2 shadow-lg', collapsed ? 'w-[260px]' : 'w-[232px]')}
          >
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索项目名称或编号"
                className="h-8 w-full rounded-md border border-line-strong bg-control pl-8 pr-2.5 text-xs text-ink placeholder:text-ink-muted focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-ink-muted">暂无匹配项目</p>
              ) : filtered.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => void handleSwitch(project.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-subtle',
                    project.id === activeProjectId && 'bg-brand-subtle',
                  )}
                >
                  <span
                    className={cn('h-1.5 w-1.5 shrink-0 rounded-full', project.isComplete ? 'bg-[var(--status-success)]' : 'bg-[var(--status-info)]')}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-[13px] font-medium text-ink">{project.name}</strong>
                    <small className="block truncate text-[11px] text-ink-muted tabular-nums">{project.projectCode}</small>
                  </span>
                  {project.id === activeProjectId ? <Check className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" /> : null}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleCreate}
              disabled={busy}
              className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-line text-xs font-medium text-ink-secondary hover:bg-surface-subtle hover:text-ink"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              新建项目
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <CreateProjectModal
        open={showCreate}
        onOpenChange={setShowCreate}
        onCreate={performCreate}
        onError={(msg) => showToast(msg, 'error')}
      />
      <BlockCreateProjectDialog
        open={!!blockProject}
        conflictingProject={blockProject}
        busy={blockBusy}
        onContinue={() => { void handleBlockContinue(); }}
        onDelete={() => { void handleBlockDelete(); }}
        onCancel={() => setBlockProject(null)}
      />
    </>
  );
}

export default Sidebar;
