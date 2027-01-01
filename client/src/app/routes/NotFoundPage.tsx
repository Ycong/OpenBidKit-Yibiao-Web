import { useNavigate } from 'react-router-dom';
import { Button } from '../../shared/ui/primitives';
import { useSafeBack } from './useSafeBack';

export default function NotFoundPage() {
  const safeBack = useSafeBack('/dashboard');
  const navigate = useNavigate();

  return (
    <div className="flex justify-center py-10">
      <section aria-labelledby="not-found-title" className="w-full max-w-2xl rounded-lg border border-line bg-surface p-10 text-center shadow-sm">
        <span className="text-xs font-semibold tracking-[0.08em] text-brand">404</span>
        <h1 id="not-found-title" className="my-2 text-2xl font-semibold text-ink">页面不存在</h1>
        <p className="mb-6 text-sm leading-[1.7] text-ink-secondary">
          你访问的地址可能已变更或输入有误，可以返回上一页或回到工作台。
        </p>
        <div className="flex justify-center gap-3">
          <Button variant="secondary" size="lg" onClick={safeBack}>返回上一页</Button>
          <Button variant="primary" size="lg" onClick={() => navigate('/dashboard', { replace: true })}>
            回到仪表盘
          </Button>
        </div>
      </section>
    </div>
  );
}
