import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../shared/ui/primitives';
import type { WorkspaceDatabasePhase, WorkspaceDatabaseStatus } from '../shared/types';

interface WorkspaceDatabaseGateProps {
  children: ReactNode;
}

const DATABASE_VERSION_TOO_NEW_MARKER = '高于当前客户端支持版本';

const phaseLabels: Record<WorkspaceDatabasePhase, string> = {
  checking: '正在检查本地数据库',
  repairing: '正在修复本地数据库结构',
  'backing-up': '正在备份本地数据库',
  upgrading: '正在升级本地数据库',
  ready: '本地数据库已就绪',
  error: '本地数据库初始化失败',
};

function WorkspaceDatabaseGate({ children }: WorkspaceDatabaseGateProps) {
  const [status, setStatus] = useState<WorkspaceDatabaseStatus | null>(null);
  const [showGate, setShowGate] = useState(false);

  const openReleasePage = async () => {
    const url = await window.yibiao?.getUpdateDownloadUrl();
    if (url) {
      await window.yibiao?.openExternal(url);
    }
  };

  useEffect(() => {
    const database = window.yibiao?.database;
    if (!database) {
      setStatus({ phase: 'ready', ready: true, message: '本地数据库已就绪' });
      return;
    }

    let mounted = true;
    const unsubscribe = database.onStatus((nextStatus) => {
      if (mounted) setStatus(nextStatus);
    });

    database.getStatus()
      .then((nextStatus) => {
        if (mounted) setStatus(nextStatus);
      })
      .catch((error) => {
        if (!mounted) return;
        setStatus({
          phase: 'error',
          ready: false,
          message: error?.message || '读取本地数据库状态失败',
        });
      });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const ready = status?.ready === true || status?.phase === 'ready';
  const failed = status?.phase === 'error';

  useEffect(() => {
    if (ready) {
      setShowGate(false);
      return undefined;
    }
    if (failed) {
      setShowGate(true);
      return undefined;
    }

    const timer = window.setTimeout(() => setShowGate(true), 150);
    return () => window.clearTimeout(timer);
  }, [failed, ready]);

  if (ready) {
    return <>{children}</>;
  }

  if (!showGate) {
    return null;
  }

  const title = status ? phaseLabels[status.phase] : '正在准备本地数据库';
  const message = status?.message || '正在检查并升级本地数据库，请稍候';
  const showReleaseLink = failed && message.includes(DATABASE_VERSION_TOO_NEW_MARKER);

  return (
    <div className="grid h-screen w-screen place-items-center bg-canvas p-8 text-ink" role="status" aria-live="polite">
      <div className="flex w-[min(560px,100%)] items-center gap-[22px] rounded-lg border border-line bg-surface p-[30px] shadow-sm max-[640px]:flex-col max-[640px]:items-start max-[640px]:p-6">
        <div className={failed
          ? 'grid h-[58px] w-[58px] shrink-0 place-items-center rounded-lg bg-[var(--status-danger-bg)] text-[28px] font-extrabold text-[var(--status-danger)] shadow-sm'
          : 'grid h-[58px] w-[58px] shrink-0 place-items-center rounded-lg bg-surface text-[28px] font-extrabold text-ink shadow-sm'}>
          {failed ? '!' : <span className="h-6 w-6 animate-spin [animation-duration:880ms] rounded-full border-[3px] border-surface-subtle border-t-line-strong" aria-hidden="true" />}
        </div>
        <div className="min-w-0">
          <p className="mb-2 text-xs font-bold tracking-[0.16em] text-brand">本地工作区</p>
          <h1 className="m-0 text-2xl font-bold leading-[1.3] text-ink">{title}</h1>
          <p className="mb-0 mt-2.5 text-sm leading-[1.7] text-ink-secondary">{message}</p>
          {!failed && <small className="mt-3 block text-xs leading-[1.6] text-ink-muted">完成前请不要关闭应用，数据库就绪后会自动进入工作台。</small>}
          {failed && <small className="mt-3 block text-xs leading-[1.6] text-ink-muted">请重启应用重试；如果仍然失败，请联系技术支持并保留错误信息。</small>}
          {showReleaseLink && (
            <div className="mt-[18px] flex flex-wrap items-center gap-3 max-[640px]:flex-col max-[640px]:items-start">
              <Button variant="primary" size="lg" onClick={openReleasePage}>下载新版客户端</Button>
              <span className="text-xs leading-[1.6] text-ink-muted">将打开当前自动更新渠道的新版下载地址，请下载并安装新版客户端后重试。</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default WorkspaceDatabaseGate;
