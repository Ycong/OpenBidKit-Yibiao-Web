import { DocxEditor, useEditorState } from '@docx-editor.dev/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { buildTemplatePreviewIncrement } from '../templatePreviewIncrement';
import { Button } from '../../../shared/ui/primitives';

function WordPreviewStatus({ onRetry }: { onRetry: () => void }) {
  const error = useEditorState((snapshot) => snapshot.parseError);
  const loading = useEditorState((snapshot) => snapshot.isLoading || Boolean(snapshot.isOpening));
  if (!error && !loading) return null;
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-ink-secondary" role={error ? 'alert' : 'status'}>
      <strong>{error ? 'Word 加载失败' : '正在打开 Word…'}</strong>
      {error && (
        <>
          <p className="m-0 max-w-[520px] text-[13px] leading-[1.6]">{error}</p>
          <Button variant="secondary" size="lg" type="button" onClick={onRetry}>重新加载</Button>
        </>
      )}
    </div>
  );
}

interface TemplateWordPreviewProps {
  config: ExportFormatConfig;
}

// 模板设置页真实 Word 预览：300ms 防抖 + AbortController，旧请求的迟到响应不会覆盖新配置。
export default function TemplateWordPreview({ config }: TemplateWordPreviewProps) {
  const increment = useMemo(() => buildTemplatePreviewIncrement(config), [config]);
  const [documentBytes, setDocumentBytes] = useState<Uint8Array | null>(null);
  const [engine, setEngine] = useState('');
  const [fallback, setFallback] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const successfulSignatureRef = useRef('');
  const pendingSignatureRef = useRef('');

  useEffect(() => {
    if (successfulSignatureRef.current === increment.signature && documentBytes) {
      setError('');
      return;
    }
    if (pendingSignatureRef.current === increment.signature) return;
    const controller = new AbortController();
    const signature = increment.signature;
    const timer = window.setTimeout(() => {
      pendingSignatureRef.current = signature;
      setPending(true);
      setError('');
      const renderPreview = window.yibiao?.templates?.renderPreview;
      if (!renderPreview) {
        pendingSignatureRef.current = '';
        setPending(false);
        setError('当前环境不支持模板 Word 预览。');
        return;
      }
      renderPreview(increment.html, increment.exportFormat, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          successfulSignatureRef.current = signature;
          setDocumentBytes(new Uint8Array(result.bytes));
          setEngine(result.engine || '');
          setFallback(result.fallback || '');
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          setError(reason instanceof Error ? reason.message : String(reason));
        })
        .finally(() => {
          if (pendingSignatureRef.current === signature) pendingSignatureRef.current = '';
          if (!controller.signal.aborted) setPending(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [documentBytes, increment, reloadVersion]);

  const retry = () => {
    successfulSignatureRef.current = '';
    pendingSignatureRef.current = '';
    setDocumentBytes(null);
    setError('');
    setReloadVersion((value) => value + 1);
  };

  const headerNote = engine === 'docx-builder' || fallback
    ? '真实 Word 渲染（当前为简化降级模式）'
    : '真实 Word 渲染 · 约 0.3 秒自动更新';

  return (
    <aside
      className="group-data-[fullscreen=true]/fullscreen:relative group-data-[fullscreen=true]/fullscreen:top-auto group-data-[fullscreen=true]/fullscreen:h-screen group-data-[fullscreen=true]/fullscreen:max-h-none group-data-[fullscreen=true]/fullscreen:min-h-0 group-data-[fullscreen=true]/fullscreen:w-full sticky top-0 flex h-[calc(100vh-160px)] max-h-[calc(100vh-160px)] min-w-0 flex-col overflow-hidden bg-transparent max-[1100px]:relative max-[1100px]:top-auto max-[1100px]:h-[600px] max-[1100px]:max-h-none"
      aria-label="模板真实 Word 预览"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 pb-2">
        <span className="text-xs font-extrabold tracking-[0.06em] text-brand">真实 Word 预览</span>
        <span className="min-w-0 truncate text-[11px] text-ink-muted" title={headerNote}>{headerNote}</span>
      </div>
      <div className="yb-paper-scope relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-brand-subtle">
        {documentBytes && (
          <DocxEditor
            className="min-h-0 flex-1"
            document={documentBytes}
            mode="view"
            chrome={false}
            navigation={false}
            rulers={false}
            locale="zh-CN"
          >
            <WordPreviewStatus onRetry={retry} />
          </DocxEditor>
        )}
        {!documentBytes && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-secondary" role={error ? 'alert' : 'status'}>
            <strong>{error ? 'Word 预览生成失败' : '正在生成 Word 预览…'}</strong>
            {error ? (
              <>
                <p className="m-0 max-w-[460px] text-[13px] leading-[1.6]">{error}</p>
                <Button variant="secondary" size="lg" type="button" onClick={retry}>重新加载</Button>
              </>
            ) : (
              <p className="m-0 max-w-[460px] text-[13px] leading-[1.6]">正在按当前模板配置生成真实 Word 样张。</p>
            )}
          </div>
        )}
        {documentBytes && pending && !error && (
          <div className="absolute right-3 top-3 rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-extrabold text-brand shadow-sm" role="status">
            正在更新预览…
          </div>
        )}
        {documentBytes && error && (
          <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color:var(--status-danger)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]" role="alert">
            <span className="min-w-0 flex-1">预览更新失败：{error}</span>
            <Button variant="secondary" size="sm" type="button" onClick={retry}>重试</Button>
          </div>
        )}
      </div>
    </aside>
  );
}
