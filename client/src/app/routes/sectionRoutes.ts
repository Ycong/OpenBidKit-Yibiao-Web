import type { SectionId } from '../../shared/types/navigation';
import { getParentMenuItemBySection } from '../menuConfig';

/**
 * SectionId ↔ URL 双向桥接（P0 向后兼容层）。
 * 既有业务页仍接收 onSectionChange(section)，路由适配层只需传入
 * (s) => navigate(sectionIdToPath(s))，无需一次性改写所有业务组件 Props。
 */

export interface SectionRouteParams {
  projectId?: string | number;
  templateId?: string;
  step?: string;
  tab?: string;
  section?: string;
  articleId?: string;
  tool?: string;
}

export const TECHNICAL_PLAN_STEPS = [
  'document-analysis',
  'bid-analysis',
  'outline-generation',
  'global-facts',
  'content-edit',
] as const;

export const EXISTING_PLAN_EXPANSION_STEPS = [
  'document-analysis',
  'bid-analysis',
  'outline-generation',
  'global-facts',
  'expand',
] as const;

export const FEASIBILITY_STEPS = [
  'materials',
  'sources',
  'analysis',
  'outline',
  'parameters',
  'content',
] as const;

/** 每个 SectionId 的规范路径；动态占位段以 : 开头。 */
export const SECTION_PATHS: Record<SectionId, string> = {
  dashboard: '/dashboard',
  'project-summary': '/projects/:projectId/summary',
  'bid-generation': '/bid-generation',
  'technical-plan': '/bid-generation/technical-plan/:step?',
  'feasibility-report': '/bid-generation/feasibility-report/:step?',
  'existing-plan-expansion': '/bid-generation/existing-plan-expansion/:step?',
  'business-bid': '/bid-generation/business-bid',
  'response-deviation-table': '/bid-generation/response-deviation',
  'dual-layer-pdf': '/bid-generation/dual-layer-pdf',
  'knowledge-base': '/knowledge-base',
  'document-knowledge-base': '/knowledge/documents',
  'image-knowledge-base': '/knowledge/images',
  'credential-library': '/knowledge/credentials',
  'tool-asset-library': '/knowledge/tools',
  'company-qualification-library': '/knowledge/company-qualifications',
  'personnel-qualification-library': '/knowledge/personnel-qualifications',
  'bid-check': '/bid-check',
  'duplicate-check': '/bid-check/duplicate',
  'rejection-check': '/bid-check/rejection',
  'blind-check': '/bid-check/blind',
  'template-settings': '/template-settings',
  'my-templates': '/templates/mine',
  'new-template': '/templates/new',
  'export-format': '/templates/new',
  'developer-test': '/developer-test',
  'developer-multimodal-test': '/developer/multimodal-test',
  'developer-layout-budget-test': '/developer/layout-budget-test',
  'developer-json-test': '/developer/json-test',
  'developer-prompt-lab': '/developer/prompt-lab',
  'developer-parser-sandbox': '/developer/parser-sandbox',
  'developer-export-preview': '/developer/export-preview',
  'developer-expansion-replace-test': '/developer/expansion-replace-test',
  'developer-opencode-agent-test': '/developer/opencode-agent-test',
  settings: '/settings/:tab?',
  docs: '/docs',
  'docs-usage': '/docs/usage/:articleId?',
  'docs-config': '/docs/config/:articleId?',
  faq: '/faq',
  'service-center': '/service-center',
  notices: '/service-center/notices',
  changelogs: '/service-center/changelogs',
  'featured-resources': '/service-center/featured-resources',
  'plugin-guide': '/service-center/plugin-guide',
  'user-management': '/admin/users',
  'prompt-management': '/admin/prompts',
};

/** 将模板路径中的动态段替换为实际值；未提供可选段时自动裁剪。 */
export function sectionIdToPath(section: SectionId, params: SectionRouteParams = {}): string {
  let path = SECTION_PATHS[section] ?? '/dashboard';
  if (section === 'my-templates' && params.templateId) {
    return `/templates/mine/${encodeURIComponent(params.templateId)}/edit`;
  }
  const replacements: Record<string, string | undefined> = {
    ':projectId': params.projectId != null ? encodeURIComponent(String(params.projectId)) : 'current',
    ':step': params.step ? encodeURIComponent(params.step) : undefined,
    ':tab': params.tab ? encodeURIComponent(params.tab) : undefined,
    ':section': params.section ? encodeURIComponent(params.section) : undefined,
    ':articleId': params.articleId ? encodeURIComponent(params.articleId) : undefined,
    ':templateId': params.templateId ? encodeURIComponent(params.templateId) : undefined,
    ':tool': params.tool ? encodeURIComponent(params.tool) : undefined,
  };
  for (const [token, value] of Object.entries(replacements)) {
    if (value) {
      path = path.replace(token, value);
    } else {
      path = path.replace(`/${token}`, '');
    }
  }
  return path.replace(/\/+$/, '') || '/';
}

/** 按最长前缀匹配具体路径（含分组路径），返回对应 SectionId。 */
export function pathToSectionId(pathname: string): SectionId {
  const normalized = `/${pathname.replace(/^\/+|\/+$/g, '')}`;
  if (normalized === '/' || normalized === '/login') return 'dashboard';

  if (normalized.startsWith('/templates/mine/') && normalized.endsWith('/edit')) return 'my-templates';
  if (normalized.startsWith('/projects/') && normalized.endsWith('/summary')) return 'project-summary';
  if (normalized.startsWith('/docs/usage')) return 'docs-usage';
  if (normalized.startsWith('/docs/config')) return 'docs-config';
  if (normalized.startsWith('/settings/')) return 'settings';
  if (normalized.startsWith('/developer/')) {
    const tool = normalized.slice('/developer/'.length);
    const matched = (Object.entries(SECTION_PATHS) as [SectionId, string][])
      .find(([id, path]) => id.startsWith('developer-') && path === `/developer/${tool}`);
    return matched?.[0] ?? 'developer-test';
  }

  const entries = (Object.entries(SECTION_PATHS) as [SectionId, string][])
    .map(([id, template]) => ({ id, base: template.replace(/\/:[^/]+\??/g, '') }))
    .filter(({ base }) => !base.includes(':'))
    .sort((a, b) => b.base.length - a.base.length);

  const exact = entries.find(({ base }) => base === normalized);
  if (exact) return exact.id;
  const prefix = entries.find(({ base }) => normalized.startsWith(`${base}/`));
  return prefix?.id ?? 'dashboard';
}

/** 从当前路径解析编辑模板 ID（取代 AppRouter 的 editingTemplateId 内存态）。 */
export function parseEditingTemplateId(pathname: string): string | null {
  const match = pathname.match(/^\/templates\/mine\/([^/]+)\/edit\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

/** 面包屑标题：优先使用菜单项标签，缺失时回退到 SectionId。 */
export function getSectionBreadcrumb(section: SectionId, developerMode: boolean) {
  const parent = getParentMenuItemBySection(section, developerMode);
  const isChild = parent && parent.id !== section;
  return {
    groupLabel: isChild ? parent.label : undefined,
    title: isChild
      ? parent.children?.find((item) => item.id === section)?.label ?? section
      : parent?.label ?? section,
  };
}

/** 防 Open Redirect：只允许站内绝对路径，且不能是协议相对 URL。 */
export function safeRedirectPath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;
  if (value.startsWith('/\\')) return null;
  return value;
}
