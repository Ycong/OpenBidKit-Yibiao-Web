// 登录/注册页：企业级左右分栏布局，保留首次强制改密与开源归属声明。
// 注册成功后账号 status=pending，需管理员审批。
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, FileSearch, FileText, ShieldCheck } from 'lucide-react';
import { useAuth, register } from '../shared/api/auth';
import { useSystemSettings } from '../shared/api/system-settings';
import OpenSourceNotice from '../components/OpenSourceNotice';
import InitialPasswordChangeDialog from './InitialPasswordChangeDialog';
import { AlertBanner, Button, Field, Input, Tabs } from '../shared/ui/primitives';
import logoUrl from '../../assets/icon_256.png';

const PHONE_RE = /^1[3-9]\d{9}$/;

const VALUES = [
  { icon: FileSearch, title: '智能解析招标文件', desc: '结构化抽取评分办法、废标条款与项目要求' },
  { icon: FileText, title: '章节级正文生成与配图', desc: '按目录逐章编制，支持知识库素材与图表引用' },
  { icon: ShieldCheck, title: '合规校验闭环', desc: '废标项、查重与暗标格式风险一站式核查' },
];

export default function LoginPage() {
  const {
    login,
    initialPasswordChange,
    changeInitialPassword,
    clearInitialPasswordChange,
  } = useAuth();
  const { data: systemSettings } = useSystemSettings();
  const systemName = systemSettings?.systemName || '易标投标工具箱web版';
  const logoSrc = systemSettings?.logoDataUrl || logoUrl;

  useEffect(() => {
    document.title = systemName;
  }, [systemName]);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [name, setName] = useState('');
  const [dept, setDept] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const initialPasswordExpiryRef = useRef<number | null>(null);

  const returnInitialPasswordChangeToLogin = useCallback((message: string) => {
    initialPasswordExpiryRef.current = null;
    clearInitialPasswordChange();
    setMode('login');
    setPassword('');
    setConfirm('');
    setInfo('');
    setError(message);
  }, [clearInitialPasswordChange]);

  const onInitialPasswordExpired = useCallback(() => {
    returnInitialPasswordChangeToLogin('改密凭证已过期，请重新登录');
  }, [returnInitialPasswordChangeToLogin]);

  useEffect(() => {
    if (initialPasswordChange) {
      initialPasswordExpiryRef.current = initialPasswordChange.expiresAt;
      return;
    }
    const previousExpiry = initialPasswordExpiryRef.current;
    if (previousExpiry !== null && Date.now() >= previousExpiry) {
      onInitialPasswordExpired();
    }
  }, [initialPasswordChange, onInitialPasswordExpired]);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError('');
    setInfo('');
  };

  const onLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!phone.trim()) {
      setError('请输入账号');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const result = await login(phone, password);
      if (result === 'password-change-required') {
        setPassword('');
      }
    } catch (err) {
      const ex = err as { response?: { data?: { error?: string } } };
      setError(ex.response?.data?.error || '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const onRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (!PHONE_RE.test(phone)) {
      setError('请输入有效的 11 位手机号');
      return;
    }
    if (!name.trim()) {
      setError('请输入姓名');
      return;
    }
    if (password.length < 8) {
      setError('密码至少 8 位');
      return;
    }
    if (password !== confirm) {
      setError('两次密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const msg = await register(phone, password, name.trim(), dept.trim());
      setConfirm('');
      setPassword('');
      setName('');
      setDept('');
      setError('');
      setMode('login');
      setInfo(msg || '注册成功，请等待管理员审批后登录');
    } catch (err) {
      const ex = err as { response?: { data?: { error?: string } } };
      setError(ex.response?.data?.error || '注册失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-full w-full grid-cols-1 bg-surface lg:grid-cols-12">
      {/* 左侧品牌与价值主张 */}
      <section
        className="relative hidden flex-col justify-between overflow-hidden bg-[#0f172a] px-10 py-10 text-white lg:col-span-5 lg:flex"
        style={{
          backgroundImage:
            'linear-gradient(rgba(148,163,184,0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.07) 1px, transparent 1px)',
          backgroundSize: '32px 32px',
        }}
        aria-label="产品介绍"
      >
        <div className="relative z-10">
          <div className="flex items-center gap-3">
            <img src={logoSrc} alt="" className="h-9 w-9 rounded-md bg-white/95 p-1 object-contain" />
            <div>
              <strong className="block text-base font-semibold tracking-tight">{systemName}</strong>
              <span className="text-xs text-slate-400">企业投标文档智能工作台</span>
            </div>
          </div>

          <div className="mt-16">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">Enterprise Bidding Workspace</span>
            <h1 className="mt-3 text-2xl font-semibold leading-snug tracking-tight">
              从招标文件到合规标书，<br />全流程可控、可追溯
            </h1>
            <p className="mt-3 max-w-md text-[13px] leading-[1.7] text-slate-400">
              面向政企投标团队的一体化编制与审校平台，统一项目资料、知识资产与合规检查。
            </p>
          </div>

          <ul className="mt-10 flex flex-col gap-5">
            {VALUES.map(({ icon: Icon, title, desc }) => (
              <li key={title} className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-800/80 text-slate-200">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <strong className="block text-[13px] font-medium text-slate-100">{title}</strong>
                  <span className="mt-0.5 block text-xs leading-[1.6] text-slate-400">{desc}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative z-10 mt-10 border-t border-slate-800 pt-5">
          <OpenSourceNotice variant="login" />
        </div>
      </section>

      {/* 右侧认证表单 */}
      <section className="flex items-center justify-center px-6 py-10 lg:col-span-7">
        <div className="w-full max-w-[400px]">
          <div className="mb-7 flex items-center gap-2.5 lg:hidden">
            <img src={logoSrc} alt="" className="h-8 w-8 rounded-md object-contain" />
            <strong className="text-base font-semibold text-ink">{systemName}</strong>
          </div>

          <h2 className="text-xl font-semibold leading-[28px] tracking-tight text-ink">
            {mode === 'login' ? '登录工作台' : '注册新账号'}
          </h2>
          <p className="mt-1.5 text-[13px] text-ink-secondary">
            {mode === 'login' ? '使用账号密码进入系统' : '提交后等待管理员审批方可登录'}
          </p>

          <Tabs
            className="mt-6 w-full"
            variant="segmented"
            value={mode}
            onChange={switchMode}
            ariaLabel="登录或注册"
            items={[
              { id: 'login', label: '登录' },
              { id: 'register', label: '注册' },
            ]}
          />

          <form className="mt-6 flex flex-col gap-4" onSubmit={mode === 'login' ? onLogin : onRegister}>
            {error ? <AlertBanner tone="danger" title={error} /> : null}
            {info ? <AlertBanner tone="success" title={info} /> : null}

            <Field label={mode === 'login' ? '账号' : '手机号'} required htmlFor="auth-account">
              <Input
                id="auth-account"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={mode === 'login' ? '手机号 / admin' : '请输入 11 位手机号'}
                maxLength={mode === 'login' ? undefined : 11}
                autoComplete={mode === 'login' ? 'username' : 'tel'}
              />
            </Field>

            {mode === 'register' && (
              <>
                <Field label="姓名" required htmlFor="auth-name">
                  <Input id="auth-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="请输入姓名" autoComplete="name" />
                </Field>
                <Field label="部门" htmlFor="auth-dept">
                  <Input id="auth-dept" value={dept} onChange={(e) => setDept(e.target.value)} placeholder="选填，如 投标部" autoComplete="organization" />
                </Field>
              </>
            )}

            <Field label="密码" required htmlFor="auth-password">
              <Input
                id="auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? '至少 8 位' : '请输入密码'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
            </Field>

            {mode === 'register' && (
              <Field label="确认密码" required htmlFor="auth-confirm">
                <Input
                  id="auth-confirm"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="再次输入密码"
                  autoComplete="new-password"
                />
              </Field>
            )}

            <Button type="submit" size="lg" loading={busy} className="mt-1 w-full">
              {mode === 'login' ? '登录' : '提交注册'}
            </Button>
          </form>

          <p className="mt-6 flex items-center gap-1.5 text-xs text-ink-muted">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            账号与项目数据受权限隔离保护
          </p>

          <div className="mt-6 lg:hidden">
            <OpenSourceNotice variant="app" />
          </div>
        </div>
      </section>

      <InitialPasswordChangeDialog
        key={initialPasswordChange?.expiresAt ?? 'closed'}
        open={initialPasswordChange !== null}
        expiresAt={initialPasswordChange?.expiresAt ?? null}
        onSubmit={changeInitialPassword}
        onExpired={onInitialPasswordExpired}
        onTerminalError={returnInitialPasswordChangeToLogin}
      />
    </div>
  );
}
