import { useNavigate } from 'react-router-dom';
import { useSafeBack } from './useSafeBack';

export default function NotFoundPage() {
  const safeBack = useSafeBack('/dashboard');
  const navigate = useNavigate();

  return (
    <div className="page-stack">
      <section className="panel" style={{ padding: '40px 24px', textAlign: 'center' }}>
        <span className="section-kicker">404</span>
        <h2 style={{ margin: '8px 0' }}>页面不存在</h2>
        <p className="muted-text" style={{ marginBottom: 24 }}>
          你访问的地址可能已变更或输入有误，可以返回上一页或回到工作台。
        </p>
        <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
          <button type="button" className="secondary-action" onClick={safeBack}>返回上一页</button>
          <button type="button" className="primary-action" onClick={() => navigate('/dashboard', { replace: true })}>
            回到仪表盘
          </button>
        </div>
      </section>
    </div>
  );
}
