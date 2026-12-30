import { DocxEditor, useEditorState } from '@docx-editor.dev/react';
import { useEffect, useState } from 'react';
import type { OutlineItem } from '../../../shared/types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { previewWord } from '../../../shared/api/export';

interface ContentWordPreviewProps {
  outline: OutlineItem[];
  exportFormat?: ExportFormatConfig | null;
  projectName?: string;
  requestVersion: number;
  contentContext: object;
}

// 订阅编辑器自身的解析状态，不用定时器猜测 Word 是否已打开。
function WordDocumentStatus({ onRetry }: { onRetry: () => void }) {
  const error = useEditorState((snapshot) => snapshot.parseError);
  const loading = useEditorState((snapshot) => snapshot.isLoading || Boolean(snapshot.isOpening));
  if (!error && !loading) return null;
  return (
    <div className="content-word-status" role={error ? 'alert' : 'status'}>
      <strong>{error ? 'Word 加载失败' : '正在打开 Word…'}</strong>
      {error && <><p>{error}</p><button type="button" className="secondary-action" onClick={onRetry}>重新加载</button></>}
    </div>
  );
}

// 每次打开或重新加载都按当前正文生成临时 Word；与正式导出共用同一导出管线。
export default function ContentWordPreview({ outline, exportFormat, projectName, requestVersion, contentContext }: ContentWordPreviewProps) {
  const [loaded, setLoaded] = useState<{ document?: Uint8Array; context: object }>();
  // 渲染时就撤下失效文档，不等读取结束；迟到的旧响应也不能跨快照展示。
  const document = loaded?.context === contentContext ? loaded.document : undefined;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState<{ context: object; version: number }>();
  const reloadVersion = reload?.context === contentContext ? reload.version : 0;
  const requested = Boolean(requestVersion || reloadVersion);

  const retry = () => setReload((previous) => ({ context: contentContext, version: (previous?.version || 0) + 1 }));

  useEffect(() => {
    let active = true;
    if (!requestVersion && !reloadVersion) {
      setLoading(false);
      setError('');
      return;
    }
    setLoaded(undefined);
    setLoading(true);
    setError('');
    previewWord({
      requestId: `preview-${Date.now()}`,
      project_name: projectName,
      outline,
      export_format: exportFormat ?? null,
    })
      .then((bytes) => {
        if (active) setLoaded({ document: bytes.length ? bytes : undefined, context: contentContext });
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [requestVersion, reloadVersion]);

  return (
    <div className="content-word-preview yb-paper-scope" aria-label="Word 只读预览">
      {document && (
        <DocxEditor
          className="content-word-editor"
          document={document}
          mode="view"
          chrome={false}
          navigation={false}
          rulers={false}
          locale="zh-CN"
        >
          <WordDocumentStatus onRetry={retry} />
        </DocxEditor>
      )}
      {(!document || error || loading) && (
        <div className={`content-word-status${document ? ' is-notice' : ''}`} role={error ? 'alert' : 'status'}>
          <strong>{error ? 'Word 预览失败' : loading ? '正在生成 Word 预览…' : requested ? '该小节尚无可预览正文' : '点击小节查看当前正文'}</strong>
          {error ? <p>{error}</p> : !loading && <p>每次点击小节或重新加载，都会按当前内容生成预览，后续流程仍可能修改正文。</p>}
          {!loading && <button type="button" className="secondary-action" onClick={retry}>重新加载</button>}
        </div>
      )}
    </div>
  );
}
