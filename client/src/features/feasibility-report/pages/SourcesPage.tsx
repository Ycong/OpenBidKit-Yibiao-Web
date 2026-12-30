import { useEffect, useState, type DragEvent } from 'react';
import { MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Button, Card } from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import { DOCUMENT_ACCEPT, pickFiles } from '../../../shared/api/filePicker';
import { feasibilityReportApi, feasibilityErrorMessage } from '../../../shared/api/feasibility-report';
import type { FeasibilitySourceFile } from '../types';

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';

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
    <div
      className={cn(
        'grid h-full min-h-0 flex-1 gap-4 overflow-hidden',
        hasDocumentTabs
          ? 'grid-rows-[auto_auto_minmax(0,1fr)] max-[860px]:grid-rows-[auto_auto_auto_auto]'
          : 'grid-rows-[auto_minmax(0,1fr)] max-[860px]:grid-rows-[auto_auto_auto]',
        'max-[860px]:overflow-auto',
      )}
    >
      <Card className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-6 py-5 max-[900px]:grid-cols-1">
        <div>
          <span className={SECTION_KICKER}>STEP 02</span>
          <h3 className="mt-[7px] mb-[5px] text-[22px] tracking-[-0.02em] text-ink">项目资料文件</h3>
          <p className="m-0 leading-[1.6] text-ink-secondary">可补充招标文件、可研草稿等 Word、PDF、Excel 或 Markdown；未上传也可进入资料分析。重新导入会整批替换旧资料并清空后续步骤。</p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button size="lg" onClick={() => { void chooseFiles(); }} disabled={busy}>
            {busy ? '解析中...' : sourceFiles.length ? '重新导入' : '选择资料文件'}
          </Button>
        </div>
      </Card>

      <div
        className={cn(
          'grid gap-2.5 rounded-lg border border-dashed border-brand/35 bg-surface-subtle p-3.5',
          dragging && 'border-brand bg-brand-subtle',
        )}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { void handleDrop(event); }}
      >
        {sourceFiles.length ? (
          <>
            <div className="flex items-center gap-2.5">
              <strong>已导入 {sourceFiles.length} 份资料</strong>
            </div>
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
              {sourceFiles.map((file) => (
                <li className="inline-flex max-w-[360px] items-center gap-2 rounded-full border border-line bg-surface py-1.5 pl-3 pr-2 text-[13px] text-ink" key={file.id}>
                  <strong className="overflow-hidden text-ellipsis whitespace-nowrap" title={file.fileName}>{file.fileName}</strong>
                  <small className="flex-none text-ink-secondary">{`${file.markdownChars} 字${file.parserLabel ? ` · ${file.parserLabel}` : ''}`}</small>
                  <button
                    type="button"
                    className="h-[22px] w-[22px] flex-none cursor-pointer rounded-full border-0 bg-transparent p-0 leading-none text-ink-secondary enabled:hover:bg-[var(--status-danger-bg)] enabled:hover:text-[var(--status-danger)] disabled:cursor-not-allowed"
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
          <div className="grid justify-items-start gap-1.5 rounded-lg border border-dashed border-line bg-surface-subtle p-3.5 text-ink-secondary">
            <strong className="text-ink">资料文件为可选项</strong>
            <span>把文件拖到这里，或点击右上角“选择资料文件”。支持 Word、PDF、Excel、Markdown；未上传也可仅按项目参数继续。</span>
          </div>
        )}
      </div>

      {hasDocumentTabs && (
        <div
          className="inline-flex w-max max-w-full items-center gap-1 rounded-full border border-line bg-surface-subtle p-1 shadow-[var(--yb-shadow-sm)] max-[860px]:w-full max-[860px]:overflow-x-auto"
          role="tablist"
          aria-label="可研资料正文切换"
        >
          {sourceFiles.map((file, index) => (
            <button
              key={file.id}
              type="button"
              className={cn(
                'inline-flex min-h-[38px] min-w-[116px] items-center justify-center rounded-full border-0 bg-transparent px-[18px] py-[9px] text-center text-ink-secondary transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease] max-[860px]:flex-[1_0_auto]',
                file.id === activeFile?.id && 'bg-surface text-ink shadow-[var(--yb-shadow-sm)]',
              )}
              role="tab"
              aria-selected={file.id === activeFile?.id}
              aria-controls="feasibility-source-document-panel"
              id={`feasibility-source-tab-${file.id}`}
              onClick={() => setActiveSourceId(file.id)}
            >
              <strong className="text-[15px]">{`资料${index + 1}`}</strong>
            </button>
          ))}
        </div>
      )}

      <section
        className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface shadow-[var(--yb-shadow)] max-[860px]:min-h-[560px]"
        role={hasDocumentTabs ? 'tabpanel' : undefined}
        id="feasibility-source-document-panel"
        aria-labelledby={hasDocumentTabs && activeFile ? `feasibility-source-tab-${activeFile.id}` : undefined}
      >
        <div className="flex min-w-0 items-center justify-between gap-3 border-b border-line px-5 py-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
          <strong className="text-[18px] text-ink">资料内容</strong>
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink-muted">{activeFile ? `${activeFile.fileName} · ${activeFile.markdownChars} 字` : '等待上传'}</span>
        </div>
        {activeFile && sourceMarkdown ? (
          <MarkdownFullscreenViewer className="markdown-viewer min-h-0" title={`${activeFile.fileName}全屏预览`} description="全屏查看当前资料解析出的 Markdown。">
            <MarkdownRenderer allowRawHtml={false}>{sourceMarkdown}</MarkdownRenderer>
          </MarkdownFullscreenViewer>
        ) : activeFile ? (
          <div className="markdown-empty-state min-h-0">
            <strong>正在读取资料正文...</strong>
            <p>文件较大时需要稍等片刻。</p>
          </div>
        ) : (
          <div className="markdown-empty-state min-h-0">
            <strong>尚未导入资料</strong>
            <p>导入后可在这里预览解析出的 Markdown。下一步会基于项目参数和资料做事实分析。</p>
          </div>
        )}
      </section>
    </div>
  );
}

export default SourcesPage;
