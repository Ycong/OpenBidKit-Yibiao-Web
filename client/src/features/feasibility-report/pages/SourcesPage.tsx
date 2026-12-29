import { useEffect, useState, type DragEvent } from 'react';
import { MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { DOCUMENT_ACCEPT, pickFiles } from '../../../shared/api/filePicker';
import { feasibilityReportApi, feasibilityErrorMessage } from '../../../shared/api/feasibility-report';
import type { FeasibilitySourceFile } from '../types';

interface SourcesPageProps {
  sourceFiles: FeasibilitySourceFile[];
  busy: boolean;
  onImport: (files: File[]) => Promise<void>;
  onRemove: (sourceId: string) => Promise<void>;
}

function SourcesPage({ sourceFiles, busy, onImport, onRemove }: SourcesPageProps) {
  const { showToast } = useToast();
  const [activeSourceId, setActiveSourceId] = useState(sourceFiles[0]?.id || '');
  const [sourceMarkdown, setSourceMarkdown] = useState('');
  const [dragging, setDragging] = useState(false);
  const activeFile = sourceFiles.find((file) => file.id === activeSourceId) || sourceFiles[0] || null;
  const hasDocumentTabs = sourceFiles.length > 1;

  useEffect(() => {
    setActiveSourceId((prev) => (sourceFiles.some((file) => file.id === prev) ? prev : (sourceFiles[0]?.id || '')));
  }, [sourceFiles]);

  useEffect(() => {
    let mounted = true;
    if (!activeFile) {
      setSourceMarkdown('');
      return undefined;
    }
    setSourceMarkdown('');
    feasibilityReportApi.readSourceMarkdown(activeFile.id).then((markdown) => {
      if (mounted) setSourceMarkdown(markdown || '');
    }).catch((error) => {
      if (mounted) showToast(feasibilityErrorMessage(error, '读取资料失败'), 'error');
    });
    return () => {
      mounted = false;
    };
  }, [activeFile, showToast]);

  const chooseFiles = async () => {
    if (busy) return;
    try {
      const files = await pickFiles({ accept: DOCUMENT_ACCEPT, multiple: true });
      if (!files?.length) {
        showToast('已取消选择', 'info');
        return;
      }
      await onImport(files);
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '资料导入失败'), 'error');
    }
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    try {
      await onImport(files);
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '资料导入失败'), 'error');
    }
  };

  return (
    <div className={`plan-step-body document-analysis-page technical-document-page feasibility-sources-page${hasDocumentTabs ? ' has-document-tabs' : ''}`}>
      <section className="panel feasibility-sources-panel">
        <div>
          <span className="section-kicker">STEP 02</span>
          <h3>项目资料文件</h3>
          <p>可补充招标文件、可研草稿等 Word、PDF、Excel 或 Markdown；未上传也可进入资料分析。重新导入会整批替换旧资料并清空后续步骤。</p>
        </div>
        <div className="feasibility-source-actions">
          <button type="button" className="primary-action" onClick={() => { void chooseFiles(); }} disabled={busy}>
            {busy ? '解析中...' : sourceFiles.length ? '重新导入' : '选择资料文件'}
          </button>
        </div>
      </section>

      <div
        className={`feasibility-dropzone${dragging ? ' is-dragging' : ''}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { void handleDrop(event); }}
      >
        {sourceFiles.length ? (
          <>
            <div className="feasibility-source-actions">
              <strong>已导入 {sourceFiles.length} 份资料</strong>
            </div>
            <ul className="feasibility-source-list">
              {sourceFiles.map((file) => (
                <li className="feasibility-source-pill" key={file.id}>
                  <strong title={file.fileName}>{file.fileName}</strong>
                  <small>{`${file.markdownChars} 字${file.parserLabel ? ` · ${file.parserLabel}` : ''}`}</small>
                  <button
                    type="button"
                    aria-label={`移除 ${file.fileName}`}
                    title="移除资料"
                    disabled={busy}
                    onClick={() => { void onRemove(file.id); }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="feasibility-source-empty">
            <strong>资料文件为可选项</strong>
            <span>把文件拖到这里，或点击右上角“选择资料文件”。支持 Word、PDF、Excel、Markdown；未上传也可仅按项目参数继续。</span>
          </div>
        )}
      </div>

      {hasDocumentTabs && (
        <div className="document-switch-tabs" role="tablist" aria-label="可研资料正文切换">
          {sourceFiles.map((file, index) => (
            <button
              key={file.id}
              type="button"
              className={`document-switch-tab${file.id === activeFile?.id ? ' is-active' : ''}`}
              role="tab"
              aria-selected={file.id === activeFile?.id}
              aria-controls="feasibility-source-document-panel"
              id={`feasibility-source-tab-${file.id}`}
              onClick={() => setActiveSourceId(file.id)}
            >
              <strong>{`资料${index + 1}`}</strong>
            </button>
          ))}
        </div>
      )}

      <section
        className="technical-document-reader-card analysis-markdown-card"
        role={hasDocumentTabs ? 'tabpanel' : undefined}
        id="feasibility-source-document-panel"
        aria-labelledby={hasDocumentTabs && activeFile ? `feasibility-source-tab-${activeFile.id}` : undefined}
      >
        <div className="analysis-result-head technical-document-reader-head">
          <strong>资料内容</strong>
          <span>{activeFile ? `${activeFile.fileName} · ${activeFile.markdownChars} 字` : '等待上传'}</span>
        </div>
        {activeFile && sourceMarkdown ? (
          <MarkdownFullscreenViewer title={`${activeFile.fileName}全屏预览`} description="全屏查看当前资料解析出的 Markdown。">
            <MarkdownRenderer allowRawHtml={false}>{sourceMarkdown}</MarkdownRenderer>
          </MarkdownFullscreenViewer>
        ) : activeFile ? (
          <div className="markdown-empty-state">
            <strong>正在读取资料正文...</strong>
            <p>文件较大时需要稍等片刻。</p>
          </div>
        ) : (
          <div className="markdown-empty-state">
            <strong>尚未导入资料</strong>
            <p>导入后可在这里预览解析出的 Markdown。下一步会基于项目参数和资料做事实分析。</p>
          </div>
        )}
      </section>
    </div>
  );
}

export default SourcesPage;
