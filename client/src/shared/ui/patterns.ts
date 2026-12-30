import type { BadgeProps } from './primitives/Badge';

/** P3/P4 页面共用的企业级语义排版组合（仅使用语义 token，不写死色值）。 */
export const pageShell = 'flex flex-col gap-5 px-6 py-5';
export const toolbarBar = 'flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3';
export const filterBar = 'flex flex-wrap items-center gap-3';
export const textAction = 'text-[13px] font-medium text-brand hover:underline disabled:cursor-not-allowed disabled:opacity-50';
export const textActionDanger = 'text-[13px] font-medium text-[var(--status-danger)] hover:underline disabled:cursor-not-allowed disabled:opacity-50';
export const subtleText = 'text-xs text-ink-secondary';
export const metaText = 'text-xs tabular-nums text-ink-muted';
export const fieldGroup = 'flex flex-col gap-1.5';
export const fieldLabel = 'text-xs font-medium text-ink-secondary';
export const controlBase = 'w-full rounded-md border border-line-strong bg-control px-3 text-[13px] text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50';
export const panelCard = 'rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.04)]';
export const sectionTitle = 'text-[15px] font-semibold leading-[22px] text-ink';
export const drawerBody = 'flex flex-col gap-4';
export const drawerFooter = 'flex items-center justify-end gap-2';

/** 资质剩余有效期 → 语义状态标签。 */
export function expiryTone(days: number | null): BadgeProps['tone'] {
  if (days === null) return 'neutral';
  if (days < 0) return 'danger';
  if (days <= 30) return 'warning';
  return 'success';
}

export function expiryLabel(days: number | null, date?: string | null): string {
  if (days === null) return '长期有效';
  if (days < 0) return `已过期 ${Math.abs(days)} 天`;
  if (days === 0) return '今日到期';
  return `剩余 ${days} 天`;
}

export function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
}
