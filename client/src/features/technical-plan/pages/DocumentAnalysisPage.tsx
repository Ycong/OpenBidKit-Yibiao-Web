import { useEffect, useState } from 'react';
import { isLibreOfficeRequiredMessage, MarkdownFullscreenViewer, MarkdownRenderer, useDocumentParseNotice, useToast } from '../../../shared/ui';
import { Button, Card } from '../../../shared/ui/primitives';
import { useConfirmAction } from '../hooks/useConfirmAction';
import type { FileParserProvider } from '../../../shared/types';
import type { TechnicalPlanOriginalPlanFile, TechnicalPlanPricedBoqFile, TechnicalPlanState, TechnicalPlanTenderFile, TechnicalPlanTenderSourceFile, TechnicalPlanWorkflowKind } from '../types';

type TechnicalPlanUploadBusy =
  | 'tender'
  | 'originalPlan'
  | 'pricedBoq'
  | 'removeTender'
  | 'removeOriginalPlan'
  | 'removePricedBoq'
  | null;

const parserLabels: Record<FileParserProvider, string> = {
  local: '本地解析',
  'mineru-accurate-api': 'MinerU 精准解析 API',
  'mineru-agent-api': 'MinerU-Agent 轻量解析 API',
};

const documentLabels = {
  tender: '招标文件',
  originalPlan: '原方案',
  pricedBoq: '已标价工程量清单',
};

function DocumentFilePill({ file }: { file: { fileName: string; parserLabel?: string; markdownChars: number } }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-surface p-3">
      <div className="grid h-[46px] w-[46px] flex-[0_0_46px] place-items-center rounded-lg bg-surface text-xs font-black text-ink">MD</div>
      <div className="grid min-w-0 flex-1 gap-1">
        <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-ink">{file.fileName}</strong>
        <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink-secondary">{[file.parserLabel, `${file.markdownChars} 字`].filter(Boolean).join(' · ')}</span>
      </div>
    </div>
  );
}

interface DocumentAnalysisPageProps {
  workflowKind: TechnicalPlanWorkflowKind;
  tenderFile: TechnicalPlanTenderFile | null;
  tenderFiles: TechnicalPlanTenderSourceFile[];
  tenderMarkdown: string;
  originalPlanFile: TechnicalPlanOriginalPlanFile | null;
  originalPlanMarkdown: string;
  pricedBoqFile?: TechnicalPlanPricedBoqFile | null;
  hasGeneratedOutline: boolean;
  onFileImported: (state: TechnicalPlanState, markdown: string) => void;
  onOriginalPlanImported: (state: TechnicalPlanState, markdown: string) => void;
  onDocumentsUpdated: (state: TechnicalPlanState, markdown?: { tender?: string; originalPlan?: string }) => void;
}

function DocumentAnalysisPage({
  workflowKind,
  tenderFile,
  tenderFiles,
  tenderMarkdown,
  originalPlanFile,
  originalPlanMarkdown,
  pricedBoqFile = null,
  hasGeneratedOutline,
  onFileImported,
  onOriginalPlanImported,
  onDocumentsUpdated,
}: DocumentAnalysisPageProps) {
  const [configuredParserLabel, setConfiguredParserLabel] = useState(parserLabels.local);
  const [busy, setBusy] = useState<TechnicalPlanUploadBusy>(null);
  const [activeDocumentTab, setActiveDocumentTab] = useState('tender');
  const [tenderSourceMarkdowns, setTenderSourceMarkdowns] = useState<Record<string, string>>({});
  const [loadingTenderSourceId, setLoadingTenderSourceId] = useState('');
  const [pricedBoqMarkdown, setPricedBoqMarkdown] = useState('');
  const [pricedBoqLoading, setPricedBoqLoading] = useState(false);
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();
  const { confirmAsync: confirmWipeAction, dialogElement: wipeConfirmDialog } = useConfirmAction();
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const isBusy = busy !== null;
  const firstTenderSourceId = tenderFiles[0]?.id || '';

  useEffect(() => {
    let mounted = true;

    const loadParserConfig = async () => {
      if (!window.yibiao) {
        return;
      }

      try {
        const config = await window.yibiao.config.load();
        if (mounted) {
          setConfiguredParserLabel(parserLabels[config.file_parser.provider] || parserLabels.local);
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : '读取文件解析配置失败', 'error');
      }
    };

    loadParserConfig();

    return () => {
      mounted = false;
    };
  }, [showToast]);

  useEffect(() => {
    if (isExpansionWorkflow) return;
    if (activeDocumentTab === 'pricedBoq' && pricedBoqFile) return;
    if (!firstTenderSourceId) {
      if (activeDocumentTab.startsWith('tender:')) {
        setActiveDocumentTab(pricedBoqFile ? 'pricedBoq' : 'tender');
      }
      return;
    }
    const activeTenderSourceId = activeDocumentTab.startsWith('tender:') ? activeDocumentTab.slice('tender:'.length) : '';
    if (!activeTenderSourceId || !tenderFiles.some((file) => file.id === activeTenderSourceId)) {
      setActiveDocumentTab(`tender:${firstTenderSourceId}`);
    }
  }, [activeDocumentTab, firstTenderSourceId, isExpansionWorkflow, pricedBoqFile, tenderFiles]);

  useEffect(() => {
    if (activeDocumentTab.startsWith('tender:')) return;
    if (activeDocumentTab === 'originalPlan') return;
    if (activeDocumentTab === 'pricedBoq' && pricedBoqFile) return;
    if (firstTenderSourceId) {
      setActiveDocumentTab(`tender:${firstTenderSourceId}`);
    }
  }, [activeDocumentTab, firstTenderSourceId, pricedBoqFile]);

  useEffect(() => {
    if (activeDocumentTab !== 'pricedBoq' || !pricedBoqFile) {
      if (!pricedBoqFile) setPricedBoqMarkdown('');
      return;
    }
    let mounted = true;
    setPricedBoqLoading(true);
    window.yibiao?.technicalPlan.readPricedBoqMarkdown().then((markdown) => {
      if (mounted) setPricedBoqMarkdown(markdown || '');
    }).catch((error) => {
      if (mounted) showToast(error instanceof Error ? error.message : '读取已标价工程量清单正文失败', 'error');
    }).finally(() => {
      if (mounted) setPricedBoqLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [activeDocumentTab, pricedBoqFile, showToast]);

  useEffect(() => {
    if (!activeDocumentTab.startsWith('tender:')) return;
    const sourceId = activeDocumentTab.slice('tender:'.length);
    if (!sourceId || tenderSourceMarkdowns[sourceId] !== undefined) return;
    let mounted = true;
    setLoadingTenderSourceId(sourceId);
    window.yibiao?.technicalPlan.readTenderSourceMarkdown(sourceId).then((markdown) => {
      if (mounted) {
        setTenderSourceMarkdowns((prev) => ({ ...prev, [sourceId]: markdown || '' }));
      }
    }).catch((error) => {
      if (mounted) showToast(error instanceof Error ? error.message : '读取招标文件正文失败', 'error');
    }).finally(() => {
      if (mounted) setLoadingTenderSourceId((current) => (current === sourceId ? '' : current));
    });
    return () => {
      mounted = false;
    };
  }, [activeDocumentTab, showToast, tenderSourceMarkdowns]);

  const importTenderDocument = async () => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '替换招标文件将清空现有进度',
        description: '替换招标文件会清除已生成的目录与全部正文，并重置到招标解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认替换',
      });
      if (!ok) {
        return;
      }
    }

    try {
      setBusy('tender');
      const result = await window.yibiao?.technicalPlan.importTenderDocument();

      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }

      if (!result.state || !result.markdown) {
        showToast('招标文件解析结果为空', 'error');
        return;
      }

      onFileImported(result.state, result.markdown);
      const firstSource = result.state.tenderFiles?.[0];
      if (firstSource) {
        setTenderSourceMarkdowns(result.state.tenderFiles?.length === 1 ? { [firstSource.id]: result.markdown } : {});
        setActiveDocumentTab(`tender:${firstSource.id}`);
      }
      showToast(result.message || '招标文件已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const importOriginalPlanDocument = async () => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '重新导入原始方案将清空现有进度',
        description: '重新导入原始方案会清除已生成的目录与全部正文，并重置到招标解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认重新导入',
      });
      if (!ok) {
        return;
      }
    }

    try {
      setBusy('originalPlan');
      const result = await window.yibiao?.technicalPlan.importOriginalPlanDocument();

      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }

      if (!result.state || !result.markdown) {
        showToast('原方案解析结果为空', 'error');
        return;
      }

      onOriginalPlanImported(result.state, result.markdown);
      setActiveDocumentTab('originalPlan');
      showToast(result.message || '原方案已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const importPricedBoqDocument = async () => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '替换已标价工程量清单',
        description: '替换或导入已标价工程量清单后，相关商务表格小节的既有正文会失效，需要重新生成；其余章节正文不受影响。是否继续？',
        confirmText: '确认导入',
      });
      if (!ok) return;
    }
    try {
      setBusy('pricedBoq');
      const result = await window.yibiao?.technicalPlan.importPricedBoqDocument();
      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }
      if (!result.state) {
        showToast('已标价工程量清单解析结果为空', 'error');
        return;
      }
      onDocumentsUpdated(result.state);
      setPricedBoqMarkdown(result.markdown || '');
      setActiveDocumentTab('pricedBoq');
      showToast(result.message || '已标价工程量清单已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const removeTenderSource = async (file: TechnicalPlanTenderSourceFile) => {
    if (isBusy) return;
    const ok = await confirmWipeAction({
      title: '移除招标文件',
      description: `将移除「${file.fileName}」并重新合并其余招标文件；已生成的目录、分析结果和正文会被清空，此操作不可撤销。是否继续？`,
      confirmText: '确认移除',
    });
    if (!ok) return;
    try {
      setBusy('removeTender');
      const result = await window.yibiao?.technicalPlan.removeTenderDocument(file.id);
      if (!result?.success) {
        showToast(result?.message || '移除招标文件失败', 'error');
        return;
      }
      setTenderSourceMarkdowns((prev) => {
        const next = { ...prev };
        delete next[file.id];
        return next;
      });
      onDocumentsUpdated(result.state, { tender: result.markdown || '' });
      const remaining = Array.isArray(result.state?.tenderFiles)
        ? result.state.tenderFiles as unknown as TechnicalPlanTenderSourceFile[]
        : [];
      if (remaining.length) setActiveDocumentTab(`tender:${remaining[0].id}`);
      else if (isExpansionWorkflow) setActiveDocumentTab('originalPlan');
      else if (pricedBoqFile) setActiveDocumentTab('pricedBoq');
      else setActiveDocumentTab('tender');
      showToast(result.message || '已移除招标文件', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '移除招标文件失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const removeOriginalPlan = async () => {
    if (!originalPlanFile || isBusy) return;
    const ok = await confirmWipeAction({
      title: '移除原方案',
      description: `将移除「${originalPlanFile.fileName}」。已生成的目录和正文不会保留，请确认是否继续。`,
      confirmText: '确认移除',
    });
    if (!ok) return;
    try {
      setBusy('removeOriginalPlan');
      const result = await window.yibiao?.technicalPlan.removeOriginalPlanDocument();
      if (!result?.success) {
        showToast(result?.message || '移除原方案失败', 'error');
        return;
      }
      onDocumentsUpdated(result.state, { originalPlan: '' });
      const firstTender = result.state?.tenderFile
        ? (result.state.tenderFiles?.[0] as unknown as TechnicalPlanTenderSourceFile | undefined)
        : undefined;
      if (firstTender) setActiveDocumentTab(`tender:${firstTender.id}`);
      else if (pricedBoqFile) setActiveDocumentTab('pricedBoq');
      else setActiveDocumentTab('tender');
      showToast(result.message || '已移除原方案', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '移除原方案失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const removePricedBoqDocument = async () => {
    if (!pricedBoqFile || isBusy) return;
    const ok = await confirmWipeAction({
      title: '移除已标价工程量清单',
      description: `将移除「${pricedBoqFile.fileName}」，并清空相关商务表格小节正文；其余章节正文不受影响。是否继续？`,
      confirmText: '确认移除',
    });
    if (!ok) return;
    try {
      setBusy('removePricedBoq');
      const result = await window.yibiao?.technicalPlan.removePricedBoqDocument();
      if (!result?.success) {
        showToast(result?.message || '移除已标价工程量清单失败', 'error');
        return;
      }
      onDocumentsUpdated(result.state);
      setPricedBoqMarkdown('');
      setActiveDocumentTab(firstTenderSourceId ? `tender:${firstTenderSourceId}` : isExpansionWorkflow ? 'originalPlan' : 'tender');
      showToast(result.message || '已移除已标价工程量清单', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '移除已标价工程量清单失败', 'error');
    } finally {
      setBusy(null);
    }
  };

  const selectedSectionTitle = tenderFile?.selectedSectionTitle;
  const hasSectionHint = Boolean(selectedSectionTitle);
  const activeTenderSource = activeDocumentTab.startsWith('tender:')
    ? tenderFiles.find((file) => file.id === activeDocumentTab.slice('tender:'.length)) || null
    : null;
  const visibleDocumentTab = activeDocumentTab === 'originalPlan'
    ? 'originalPlan'
    : activeDocumentTab === 'pricedBoq'
      ? 'pricedBoq'
      : 'tender';
  const activeFile = visibleDocumentTab === 'originalPlan'
    ? originalPlanFile
    : visibleDocumentTab === 'pricedBoq'
      ? pricedBoqFile
      : activeTenderSource || tenderFile;
  const activeMarkdown = visibleDocumentTab === 'originalPlan'
    ? originalPlanMarkdown
    : visibleDocumentTab === 'pricedBoq'
      ? pricedBoqMarkdown
      : activeTenderSource
        ? tenderSourceMarkdowns[activeTenderSource.id] || ''
        : tenderMarkdown;
  const readerEmptyText = visibleDocumentTab === 'originalPlan'
    ? '请上传一份已经写好的技术方案，页面会在这里展示解析后的 Markdown 正文。'
    : visibleDocumentTab === 'pricedBoq'
      ? '请上传已标价工程量清单（支持 PDF / Word），页面会在这里展示解析后的 Markdown 正文。'
      : '当前步骤只负责把招标文件解析成 Markdown。下一步再基于这里的 Markdown 内容进行 AI 标书理解。';
  const documentTabs = [
    ...(tenderFiles.length ? tenderFiles.map((file, index) => ({ id: `tender:${file.id}`, label: `招标文件${index + 1}` })) : [{ id: 'tender', label: '招标文件' }]),
    ...(isExpansionWorkflow ? [{ id: 'originalPlan', label: '原方案' }] : []),
    ...(pricedBoqFile ? [{ id: 'pricedBoq', label: '已标价工程量清单' }] : []),
  ];
  const hasDocumentTabs = isExpansionWorkflow || tenderFiles.length > 1 || Boolean(pricedBoqFile);
  const activeTenderSourceLoading = activeTenderSource && loadingTenderSourceId === activeTenderSource.id;
  const activeDocumentLoading = visibleDocumentTab === 'tender' ? activeTenderSourceLoading : visibleDocumentTab === 'pricedBoq' ? pricedBoqLoading : false;

  return (
    <div className={`grid h-full min-h-0 flex-1 gap-4 overflow-hidden ${
      hasSectionHint && hasDocumentTabs
        ? 'grid-rows-[auto_auto_auto_minmax(0,1fr)]'
        : hasSectionHint || hasDocumentTabs
          ? 'grid-rows-[auto_auto_minmax(0,1fr)]'
          : 'grid-rows-[auto_minmax(0,1fr)]'
    } max-[860px]:overflow-auto ${
      hasSectionHint || hasDocumentTabs
        ? 'max-[860px]:grid-rows-[auto_auto_auto_auto]'
        : 'max-[860px]:grid-rows-[auto_auto_auto]'
    }`}>
      <Card className="grid gap-3.5 px-6 pb-[22px] pt-5">
        <div className="flex items-center justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
          <div>
            <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">STEP 01</span>
            <h2 className="mt-2 text-[28px] font-bold tracking-[-0.035em] text-ink">选择标书</h2>
            <p className="mt-1.5 text-ink-secondary">默认解析方案：{configuredParserLabel}</p>
          </div>
        </div>

        <div className="grid gap-3">
          <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_auto] items-center gap-4 rounded-lg border border-line bg-surface py-3.5 pl-[22px] pr-[18px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
            <div className="grid gap-[5px]">
              <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold text-brand">01</span>
              <strong className="text-[19px] text-ink">招标文件</strong>
            </div>
            <div className="min-w-0">
              {tenderFile ? (
                <DocumentFilePill file={tenderFile} />
              ) : (
                <div className="grid min-h-[58px] content-center gap-1 rounded-lg border border-brand-subtle bg-surface px-3.5 py-2.5">
                  <strong className="text-sm text-ink">等待招标文件</strong>
                  <span className="text-[13px] text-ink-secondary">用于解析项目概况、技术要求、评分项和后续正文约束。</span>
                </div>
              )}
            </div>
            <div className="flex min-w-[104px] flex-wrap justify-end gap-2.5 max-[1100px]:min-w-0 max-[1100px]:justify-start">
              <Button size="lg" className="min-w-24 whitespace-nowrap" onClick={() => void importTenderDocument()} disabled={isBusy}>
                {busy === 'tender' ? '解析中...' : tenderFile ? '替换' : '上传'}
              </Button>
            </div>
          </article>

          {isExpansionWorkflow && (
            <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_auto] items-center gap-4 rounded-lg border border-line bg-surface py-3.5 pl-[22px] pr-[18px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
              <div className="grid gap-[5px]">
                <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold text-brand">02</span>
                <strong className="text-[19px] text-ink">原方案</strong>
              </div>
              <div className="min-w-0">
                {originalPlanFile ? (
                  <DocumentFilePill file={originalPlanFile} />
                ) : (
                  <div className="grid min-h-[58px] content-center gap-1 rounded-lg border border-brand-subtle bg-surface px-3.5 py-2.5">
                    <strong className="text-sm text-ink">等待原方案</strong>
                    <span className="text-[13px] text-ink-secondary">上传已经写好的技术方案，后续用于优化和扩充。</span>
                  </div>
                )}
              </div>
              <div className="flex min-w-[104px] flex-wrap justify-end gap-2.5 max-[1100px]:min-w-0 max-[1100px]:justify-start">
                <Button size="lg" className="min-w-24 whitespace-nowrap" onClick={() => void importOriginalPlanDocument()} disabled={isBusy}>
                  {busy === 'originalPlan' ? '解析中...' : originalPlanFile ? '替换' : '上传'}
                </Button>
                {originalPlanFile && (
                  <Button variant="outline" size="lg" className="min-w-24 whitespace-nowrap" onClick={() => void removeOriginalPlan()} disabled={isBusy}>
                    {busy === 'removeOriginalPlan' ? '移除中...' : '移除'}
                  </Button>
                )}
              </div>
            </article>
          )}

          <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_auto] items-center gap-4 rounded-lg border border-line bg-surface py-3.5 pl-[22px] pr-[18px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
            <div className="grid gap-[5px]">
              <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold text-brand">清单</span>
              <strong className="text-[19px] text-ink">已标价工程量清单</strong>
            </div>
            <div className="min-w-0">
              {pricedBoqFile ? (
                <DocumentFilePill file={pricedBoqFile} />
              ) : (
                <div className="grid min-h-[58px] content-center gap-1 rounded-lg border border-brand-subtle bg-surface px-3.5 py-2.5">
                  <strong className="text-sm text-ink">可选补充</strong>
                  <span className="text-[13px] text-ink-secondary">上传已标价的工程量清单（PDF / Word），用于生成相关商务表格正文。</span>
                </div>
              )}
            </div>
            <div className="flex min-w-[104px] flex-wrap justify-end gap-2.5 max-[1100px]:min-w-0 max-[1100px]:justify-start">
              <Button size="lg" className="min-w-24 whitespace-nowrap" onClick={() => void importPricedBoqDocument()} disabled={isBusy}>
                {busy === 'pricedBoq' ? '解析中...' : pricedBoqFile ? '替换' : '上传'}
              </Button>
              {pricedBoqFile && (
                <>
                  <Button variant="secondary" size="lg" className="min-w-24 whitespace-nowrap" onClick={() => setActiveDocumentTab('pricedBoq')} disabled={isBusy}>
                    查看
                  </Button>
                  <Button variant="outline" size="lg" className="min-w-24 whitespace-nowrap" onClick={() => void removePricedBoqDocument()} disabled={isBusy}>
                    {busy === 'removePricedBoq' ? '移除中...' : '移除'}
                  </Button>
                </>
              )}
            </div>
          </article>
        </div>
      </Card>

      {selectedSectionTitle && (
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-brand-subtle bg-surface px-4 py-3 text-[13px] text-ink-secondary">
          <strong className="text-ink">投标范围：</strong>
          <span>{selectedSectionTitle}</span>
        </section>
      )}

      {hasDocumentTabs && (
        <div className="inline-flex w-max max-w-full items-center gap-1 rounded-full border border-line bg-surface-subtle p-1 shadow-sm max-[860px]:w-full max-[860px]:overflow-x-auto" role="tablist" aria-label="技术方案文件正文切换">
          {documentTabs.map((tab) => {
            const isActive = tab.id === activeDocumentTab;
            return (
              <button
                type="button"
                className={`inline-flex min-h-[38px] min-w-[116px] items-center justify-center rounded-full border-0 px-[18px] py-[9px] text-center transition-colors max-[860px]:flex-[1_0_auto] ${isActive ? 'bg-surface text-ink shadow-sm' : 'bg-transparent text-ink-secondary'}`}
                role="tab"
                aria-selected={isActive}
                aria-controls={`technical-document-panel-${tab.id}`}
                id={`document-switch-tab-${tab.id}`}
                key={tab.id}
                onClick={() => setActiveDocumentTab(tab.id)}
              >
                <strong className="text-[15px]">{tab.label}</strong>
              </button>
            );
          })}
        </div>
      )}

      <Card
        className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden max-[860px]:min-h-[560px]"
        role={hasDocumentTabs ? 'tabpanel' : undefined}
        id={hasDocumentTabs ? `technical-document-panel-${activeDocumentTab}` : undefined}
        aria-labelledby={hasDocumentTabs ? `document-switch-tab-${activeDocumentTab}` : undefined}
      >
        <div className="flex min-w-0 items-center justify-between gap-3 border-b border-line px-5 py-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
          <strong className="text-[18px] text-ink">{documentLabels[visibleDocumentTab]}内容</strong>
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink-muted">{activeFile ? `${activeFile.fileName} · ${activeFile.markdownChars} 字` : '等待上传'}</span>
            {visibleDocumentTab === 'tender' && activeTenderSource && (
              <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => void removeTenderSource(activeTenderSource)} disabled={isBusy}>
                {busy === 'removeTender' ? '移除中...' : '移除当前文件'}
              </Button>
            )}
          </div>
        </div>

        {activeDocumentLoading ? (
          <div className="markdown-empty-state min-h-0">
            <strong>正在读取{documentLabels[visibleDocumentTab]}正文...</strong>
            <p>文件较大时需要稍等片刻。</p>
          </div>
        ) : activeMarkdown ? (
          <MarkdownFullscreenViewer className="markdown-viewer min-h-0" title={`${documentLabels[visibleDocumentTab]}全屏预览`}>
            <MarkdownRenderer>
              {activeMarkdown}
            </MarkdownRenderer>
          </MarkdownFullscreenViewer>
        ) : (
          <div className="markdown-empty-state min-h-0">
            <strong>尚未导入{documentLabels[visibleDocumentTab]}</strong>
            <p>{readerEmptyText}</p>
          </div>
        )}
      </Card>

      {wipeConfirmDialog}
    </div>
  );
}

export default DocumentAnalysisPage;
