import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AiHttpErrorPayload } from '../types';
import { Button } from './primitives';
import { useToast } from './ToastProvider';

function isHtmlPayload(error: AiHttpErrorPayload | null) {
  if (!error?.body) return false;
  const contentType = String(error.contentType || '').toLowerCase();
  if (contentType.includes('html')) return true;
  return /<!doctype\s+html|<html[\s>]/i.test(error.body);
}

function formatTitle(error: AiHttpErrorPayload | null) {
  if (!error?.status) return 'AI 服务商返回错误';
  return `AI 服务商返回 HTTP ${error.status}${error.statusText ? ` ${error.statusText}` : ''} 错误`;
}

function formatSource(source?: string) {
  if (!source) return 'AI 服务';
  if (source === 'text-model') return '文本模型';
  if (source === 'google-image-model') return 'Google 生图模型';
  if (source === 'openai-compatible-image-model') return '生图模型';
  if (source === 'opencode-agent') return 'OpenCode Agent';
  return source;
}

export function AiHttpErrorDialogProvider({ children }: { children: ReactNode }) {
  const [errors, setErrors] = useState<AiHttpErrorPayload[]>([]);
  const currentError = errors[0] || null;
  const { showToast } = useToast();
  const htmlPayload = useMemo(() => isHtmlPayload(currentError), [currentError]);

  useEffect(() => {
    const unsubscribe = window.yibiao?.ai?.onHttpError?.((event) => {
      setErrors((prev) => [...prev, { ...event, body: String(event.body || '') }]);
    });

    return () => unsubscribe?.();
  }, []);

  const closeCurrent = useCallback(() => {
    setErrors((prev) => prev.slice(1));
  }, []);

  const copyRawBody = useCallback(() => {
    const body = currentError?.body || '';
    if (!body) {
      showToast('当前错误没有原始返回内容', 'info');
      return;
    }

    void navigator.clipboard.writeText(body)
      .then(() => showToast('原始返回内容已复制', 'success'))
      .catch(() => showToast('复制失败，请手动选择内容复制', 'error'));
  }, [currentError?.body, showToast]);

  return (
    <>
      {children}
      <Dialog.Root open={Boolean(currentError)} onOpenChange={(open) => { if (!open) closeCurrent(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[150] bg-slate-950/40 backdrop-blur-[5px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[151] grid h-[min(760px,calc(100vh_-_40px))] w-[min(960px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] gap-3.5 overflow-hidden rounded-lg border border-line bg-surface p-[22px] shadow-lg focus:outline-none">
            <div className="flex items-start justify-between gap-4">
              <div className="grid min-w-0 gap-1.5">
                <span className="text-xs font-black tracking-[0.08em] text-[var(--status-danger)]">{formatSource(currentError?.source)}</span>
                <Dialog.Title className="m-0 text-[22px] font-black leading-[1.3] text-ink">{formatTitle(currentError)}</Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label="关闭错误详情" className="shrink-0">
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </Dialog.Close>
            </div>
            <Dialog.Description className="m-0 text-[13px] leading-[1.65] text-ink-muted">
              这是 AI 服务商返回的原始错误内容。HTTP 请求未成功，客户端没有继续解析该响应。
            </Dialog.Description>
            <div className="flex flex-wrap gap-2">
              {currentError?.contentType && <span className="rounded-full border border-line bg-line px-[9px] py-[5px] text-xs font-extrabold text-ink">{currentError.contentType}</span>}
              {currentError?.createdAt && <span className="rounded-full border border-line bg-line px-[9px] py-[5px] text-xs font-extrabold text-ink">{new Date(currentError.createdAt).toLocaleString('zh-CN')}</span>}
              {errors.length > 1 && <span className="rounded-full border border-line bg-line px-[9px] py-[5px] text-xs font-extrabold text-ink">还有 {errors.length - 1} 个错误待查看</span>}
            </div>
            <div className="min-h-0 overflow-hidden rounded-lg border border-line bg-brand-subtle">
              {htmlPayload ? (
                <iframe
                  title="AI 服务商原始错误页"
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={currentError?.body || ''}
                  className="h-full w-full border-0 bg-surface"
                />
              ) : (
                <pre className="m-0 h-full w-full overflow-auto whitespace-pre-wrap break-words bg-surface p-4 text-xs leading-[1.6] text-brand">{currentError?.body || '服务商未返回响应正文。'}</pre>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2.5">
              <Button variant="secondary" size="lg" onClick={copyRawBody}>复制原始返回</Button>
              <Dialog.Close asChild>
                <Button variant="primary" size="lg">关闭</Button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

export default AiHttpErrorDialogProvider;
