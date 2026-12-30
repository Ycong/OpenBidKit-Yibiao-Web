import {
  LICENSE_NAME,
  LICENSE_URL,
  MODIFICATION_AUTHOR,
  SOURCE_REPOSITORY_URL,
  UPSTREAM_AUTHOR,
  UPSTREAM_REPOSITORY_URL,
} from '../shared/legal';

interface OpenSourceNoticeProps {
  variant?: 'login' | 'app';
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="underline decoration-current/40 underline-offset-2 hover:decoration-current">
      {children}
    </a>
  );
}

export default function OpenSourceNotice({ variant = 'app' }: OpenSourceNoticeProps) {
  return (
    <aside
      aria-label="开源许可与源码"
      className={
        variant === 'login'
          ? 'text-[11px] leading-[1.6] text-slate-300/75'
          : 'shrink-0 border-t border-line px-6 py-2 text-[11px] leading-[1.5] text-ink-muted'
      }
    >
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <ExternalLink href={SOURCE_REPOSITORY_URL}>获取当前版本源码</ExternalLink>
        <span aria-hidden="true">·</span>
        <ExternalLink href={LICENSE_URL}>{LICENSE_NAME}</ExternalLink>
      </span>
      <span className="block">
        基于 <ExternalLink href={UPSTREAM_REPOSITORY_URL}>OpenBidKit_Yibiao</ExternalLink> 修改，
        原作者 {UPSTREAM_AUTHOR}，二开 {MODIFICATION_AUTHOR}。本软件不提供任何担保。
      </span>
    </aside>
  );
}
