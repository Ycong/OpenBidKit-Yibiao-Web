import { DocxEditor, useEditorState } from '@docx-editor.dev/react';
import { useEffect, useState } from 'react';
import { Button } from '../../../shared/ui/primitives';
import { previewBusinessChapter } from '../../../shared/api/export';

interface BusinessChapterWordPreviewProps {
  nodeId: string;
  requestVersion: number;
}

function ChapterEditorStatus({ onRetry }: { onRetry: () => void }) {
  const error = useEditorState((snapshot) => snapshot.parseError);
  const loading = useEditorState((snapshot) => snapshot.isLoading || Boolean(snapshot.isOpening));
  if (!error && !loading) return null;
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-ink-secondary" role={error ? 'alert' : 'status'}>
      <strong>{error ? 'Word 加载失败' : '正在打开 Word…'}</strong>
      {error && (
        <>
          <p className="m-0 max-w-[560px] text-[13px] leading-[1.6]">{error}</p>
          <Button variant="secondary" size="lg" type="button" onClick={onRetry}>重新加载</Button>
        </>
      )}
    </div>
  );
}

export default function BusinessChapterWordPreview({ nodeId, requestVersion }: BusinessChapterWordPreviewProps) {
  const [documentBytes, setDocumentBytes] = useState<Uint8Array | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    setDocumentBytes(null);
    setError('');
    if (!nodeId || !requestVersion) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    previewBusinessChapter(nodeId, controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return;
        setDocumentBytes(bytes.length ? bytes : null);
        if (!bytes.length) setError('该商务章节暂无可预览的 Word 内容。');
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [nodeId, requestVersion, reloadVersion]);

  return (
    <div className="yb-paper-scope relative flex h-full min-h-0 flex-col" aria-label="商务章节 Word 预览">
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
          <ChapterEditorStatus onRetry={() => setReloadVersion((value) => value + 1)} />
        </DocxEditor>
      )}
      {!documentBytes && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-secondary" role={error ? 'alert' : 'status'}>
          <strong>{error ? '商务章节预览失败' : loading ? '正在生成商务章节 Word 预览…' : '请选择要预览的商务章节'}</strong>
          {error && <p className="m-0 max-w-[560px] text-[13px] leading-[1.6]">{error}</p>}
          {!loading && (
            <Button
              variant="secondary"
              size="lg"
              type="button"
              onClick={() => setReloadVersion((value) => value + 1)}
              disabled={!nodeId}
            >
              重新加载
            </Button>
          )}
        </div>
      )}
      {documentBytes && loading && (
        <div className="absolute right-3 top-3 rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-extrabold text-brand shadow-sm" role="status">
          正在加载…
        </div>
      )}
    </div>
  );
}
