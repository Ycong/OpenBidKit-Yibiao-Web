import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * 智能返回：React Router 在 history.state 中维护递增索引 idx；
 * idx > 0 说明站内有上一条记录，否则回退到安全兜底路径。
 */
export function useSafeBack(fallbackPath = '/dashboard') {
  const navigate = useNavigate();
  return useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) {
      navigate(-1);
    } else {
      navigate(fallbackPath, { replace: true });
    }
  }, [navigate, fallbackPath]);
}
