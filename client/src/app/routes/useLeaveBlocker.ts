import { useEffect, useRef, type RefObject } from 'react';
import { useBlocker } from 'react-router-dom';
import { pathToSectionId } from './sectionRoutes';

export type LeaveGuard = ((nextSection?: string) => Promise<boolean>) & {
  /** 同步判断是否存在未保存改动或运行中任务，供 beforeunload 精确提示使用。 */
  hasPendingChanges?: () => boolean;
};

/**
 * 用 Data Router 的 useBlocker 统一拦截站内点击、浏览器后退/前进，
 * 并通过 beforeunload 阻止误刷新/关标签丢失草稿。
 * 保留既有工作流的异步 LeaveGuard 签名（弹 ConfirmDialog 后 resolve），
 * 避免在 P0 阶段重写两个 6 步工作流内部的确认逻辑。
 */
export function useLeaveBlocker(guardRef: RefObject<LeaveGuard | null>) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname !== nextLocation.pathname && Boolean(guardRef.current),
  );
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  const blockedPath = blocker.state === 'blocked' ? blocker.location.pathname : null;

  useEffect(() => {
    if (blocker.state !== 'blocked' || !blockedPath) return;
    let cancelled = false;
    const nextSection = pathToSectionId(blockedPath);
    void (guardRef.current?.(nextSection) ?? Promise.resolve(true)).then((allowed) => {
      if (cancelled) return;
      if (allowed) blockerRef.current.proceed?.();
      else blockerRef.current.reset?.();
    });
    return () => {
      cancelled = true;
    };
  }, [blocker.state, blockedPath, guardRef]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!guardRef.current?.hasPendingChanges?.()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [guardRef]);
}
