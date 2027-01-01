import { useEffect, useMemo, useState } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useToast } from '../../../shared/ui';
import type { DeveloperExpansionReplaceTestResult, DeveloperExpansionReplaceTestStatus } from '../../../shared/types/ipc';
import type { OutlineItem } from '../../../shared/types/outline';
import { Button, PageHeader, Select, Textarea } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';

interface DeveloperReplaceTestSection {
  id: string;
  title: string;
  description: string;
  path: string;
  content: string;
}

interface DeveloperReplaceTestParagraphOption {
  id: string;
  label: string;
  text: string;
}

const developerReplaceTestStatusLabels: Record<DeveloperExpansionReplaceTestStatus, string> = {
  'replace-success': '替换成功，target_text 唯一命中',
  blocked: '应用失败，未写入模拟结果',
};

const SECTION_TITLE = 'flex items-center gap-3 px-5 py-5 min-[861px]:px-9';
const SECTION_TITLE_BAR = 'h-6 w-1 shrink-0 rounded-full bg-brand';
const PANEL = 'min-w-0 rounded-lg border border-line bg-surface p-[22px] shadow-[0_1px_2px_rgba(15,23,42,0.04)]';
const PRE_CLASS = 'mt-4 max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-surface-subtle bg-brand-subtle p-4 text-xs leading-6 text-brand';
const PRE_WIDE_CLASS = 'mt-4 max-h-[520px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-surface-subtle bg-brand-subtle p-4 text-xs leading-6 text-brand';

function developerReplaceTestFlattenOutline(items: OutlineItem[] = [], parentTitles: string[] = []): DeveloperReplaceTestSection[] {
  return items.flatMap((item) => {
    const title = String(item.title || '').trim() || item.id;
    const path = [...parentTitles, title].join(' / ');
    const content = String(item.content || '').trim();
    const current = content
      ? [{
        id: item.id,
        title,
        description: String(item.description || '').trim(),
        path,
        content,
      }]
      : [];
    return [...current, ...developerReplaceTestFlattenOutline(item.children || [], [...parentTitles, title])];
  });
}

function developerReplaceTestBuildParagraphOptions(content: string): DeveloperReplaceTestParagraphOption[] {
  return String(content || '')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .slice(0, 80)
    .map((paragraph, index) => ({
      id: String(index),
      label: `${index + 1}. ${paragraph.replace(/\s+/g, ' ').slice(0, 80)}`,
      text: paragraph,
    }));
}

function developerReplaceTestFormatJson(value: unknown) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function developerReplaceTestGetStatusTone(status?: DeveloperExpansionReplaceTestStatus) {
  if (status === 'blocked') return 'text-[var(--status-danger)]';
  if (status === 'replace-success') return 'text-[var(--status-success)]';
  return 'text-ink-secondary';
}

// 开发者测试页：局部调用正式正文扩写 replace patch runtime，不保存正文、不更新技术方案状态。
function ContentExpansionReplaceTestPage() {
  const { showToast } = useToast();
  const { resolved: projectResolved, activeProjectId } = useProject();
  const [loadingState, setLoadingState] = useState(false);
  const [running, setRunning] = useState(false);
  const [sections, setSections] = useState<DeveloperReplaceTestSection[]>([]);
  const [selectedSectionId, setSelectedSectionId] = useState('');
  const [selectedParagraphId, setSelectedParagraphId] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [result, setResult] = useState<DeveloperExpansionReplaceTestResult | null>(null);

  const selectedSection = useMemo(
    () => sections.find((section) => section.id === selectedSectionId) || sections[0] || null,
    [sections, selectedSectionId],
  );

  const paragraphOptions = useMemo(
    () => developerReplaceTestBuildParagraphOptions(selectedSection?.content || ''),
    [selectedSection?.content],
  );

  const loadTechnicalPlanState = async () => {
    setLoadingState(true);
    try {
      const bridge = window.yibiao;
      if (!bridge?.technicalPlan?.loadState) {
        throw new Error('当前 preload 未暴露 technicalPlan.loadState。');
      }

      const state = await bridge.technicalPlan.loadState();
      const nextSections = developerReplaceTestFlattenOutline(state.outlineData?.outline || []);
      setSections(nextSections);
      setResult(null);

      if (!nextSections.length) {
        setSelectedSectionId('');
        setSelectedParagraphId('');
        setSelectedText('');
        showToast('当前 outlineData.outline[*].content 没有正文内容。', 'info', { title: '未找到可测试正文' });
        return;
      }

      const nextSection = nextSections.find((section) => section.id === selectedSectionId) || nextSections[0];
      const nextParagraph = developerReplaceTestBuildParagraphOptions(nextSection.content)[0];
      setSelectedSectionId(nextSection.id);
      setSelectedParagraphId(nextParagraph?.id || '');
      setSelectedText(nextParagraph?.text || '');
      showToast(`找到 ${nextSections.length} 个有正文的小节。`, 'success', { title: '已读取正文' });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取技术方案状态失败', 'error', { title: '读取失败' });
    } finally {
      setLoadingState(false);
    }
  };

  useEffect(() => {
    // 等项目上下文解析并注入 X-Project-Id 后再读取技术方案，避免首次挂载请求 400。
    if (!projectResolved || activeProjectId == null) return;
    void loadTechnicalPlanState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectResolved, activeProjectId]);

  const handleSectionChange = (sectionId: string) => {
    const section = sections.find((item) => item.id === sectionId) || null;
    const nextParagraph = developerReplaceTestBuildParagraphOptions(section?.content || '')[0];
    setSelectedSectionId(sectionId);
    setSelectedParagraphId(nextParagraph?.id || '');
    setSelectedText(nextParagraph?.text || '');
    setResult(null);
  };

  const handleParagraphChange = (paragraphId: string) => {
    const paragraph = paragraphOptions.find((item) => item.id === paragraphId) || null;
    setSelectedParagraphId(paragraphId);
    setSelectedText(paragraph?.text || '');
    setResult(null);
  };

  const runReplaceTest = async () => {
    if (!selectedSection) {
      showToast('需要先读取并选择一个已有正文小节。', 'info', { title: '请选择小节' });
      return;
    }
    if (!selectedText.trim()) {
      showToast('需要提供本次要替换的原段落。', 'info', { title: '请选择段落' });
      return;
    }

    setRunning(true);
    setResult(null);
    try {
      const bridge = window.yibiao;
      if (!bridge?.developerExpansionReplaceTest?.run) {
        throw new Error('当前 preload 未暴露 developerExpansionReplaceTest.run。');
      }

      const nextResult = await bridge.developerExpansionReplaceTest.run({
        sectionId: selectedSection.id,
        sectionTitle: selectedSection.title,
        sectionDescription: selectedSection.description,
        content: selectedSection.content,
        selectedText,
      });
      setResult(nextResult);
      showToast(
        nextResult.status === 'blocked' ? '正式 applyContentExpansionPatch 未能应用本次 patch。' : '正式 applyContentExpansionPatch 已完成模拟替换。',
        nextResult.status === 'blocked' ? 'error' : nextResult.status === 'replace-success' ? 'success' : 'info',
        { title: `正式替换逻辑：${developerReplaceTestStatusLabels[nextResult.status]}` },
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : '扩写替换测试失败', 'error', { title: '测试失败' });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={`${pageShell} h-full min-h-0 overflow-hidden`}>
      <PageHeader
        title="扩写替换测试"
        subtitle="这是开发者专用局部测试页：直接复用当前正式正文扩写 patch 解析、校验、修复和 applyContentExpansionPatch 应用逻辑。测试只做模拟应用，不保存正文，也不修改数据库。"
        actions={
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button variant="outline" onClick={loadTechnicalPlanState} disabled={loadingState || running}>
              {loadingState ? '读取中...' : '重新读取正文'}
            </Button>
            <Button onClick={runReplaceTest} disabled={loadingState || running || !selectedSection}>
              {running ? '正式逻辑测试中...' : '运行正式替换逻辑测试'}
            </Button>
          </div>
        }
      />

      <div className="grid min-h-0 grid-cols-[minmax(340px,0.95fr)_minmax(320px,1fr)] gap-[18px] overflow-auto">
        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">测试输入</strong>
          </div>

          <label className="mt-4 grid gap-2">
            <span className="text-[13px] text-ink-secondary">正文小节</span>
            <Select className="h-[42px]" value={selectedSection?.id || ''} onChange={(event) => handleSectionChange(event.target.value)} disabled={running || !sections.length}>
              {sections.map((section) => (
                <option key={section.id} value={section.id}>{section.path}</option>
              ))}
            </Select>
          </label>

          <label className="mt-4 grid gap-2">
            <span className="text-[13px] text-ink-secondary">待替换目标块</span>
            <Select className="h-[42px]" value={selectedParagraphId} onChange={(event) => handleParagraphChange(event.target.value)} disabled={running || !paragraphOptions.length}>
              {paragraphOptions.map((paragraph) => (
                <option key={paragraph.id} value={paragraph.id}>{paragraph.label}</option>
              ))}
            </Select>
          </label>

          <label className="mt-4 grid gap-2">
            <span className="text-[13px] text-ink-secondary">目标块原文，可手动调整</span>
            <Textarea className="min-h-[150px] resize-y leading-[1.7]" value={selectedText} onChange={(event) => setSelectedText(event.target.value)} rows={8} disabled={running} />
          </label>

          <div className="mt-[18px] grid gap-1.5 rounded-lg border border-[var(--status-warning)]/20 bg-[var(--status-warning-bg)] px-4 py-3.5">
            <strong className="text-[13px] font-bold text-[var(--status-danger)]">数据来源</strong>
            <span className="text-[13px] leading-[1.7] text-ink-secondary">只读取 window.yibiao.technicalPlan.loadState() 返回的 outlineData.outline[*].content。</span>
          </div>
        </section>

        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">诊断结果</strong>
          </div>

          <div className="mt-4 grid gap-2 rounded-lg border border-line bg-brand-subtle p-[18px]">
            <span className="text-[13px] text-ink-secondary">状态</span>
            <strong className={`text-xl leading-[1.35] ${developerReplaceTestGetStatusTone(result?.status)}`}>{result ? developerReplaceTestStatusLabels[result.status] : '尚未运行'}</strong>
          </div>

          <div className="mt-3.5 grid grid-cols-2 gap-2.5">
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">逻辑模式</span>
              <strong className="text-xl text-brand">正式业务逻辑</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">匹配策略</span>
              <strong className="text-xl text-brand">{result?.diagnostics.matchStrategy || '-'}</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">小节数</span>
              <strong className="text-xl text-brand">{sections.length}</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">段落数</span>
              <strong className="text-xl text-brand">{paragraphOptions.length}</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">target_text 命中</span>
              <strong className="text-xl text-brand">{result ? String(result.diagnostics.targetTextMatched) : '-'}</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">候选命中数</span>
              <strong className="text-xl text-brand">{result?.diagnostics.candidateCount ?? '-'}</strong>
            </article>
            <article className="grid gap-1.5 rounded-lg border border-line bg-surface p-3.5">
              <span className="text-[13px] text-ink-secondary">字数变化</span>
              <strong className="text-xl text-brand">{result ? result.diagnostics.deltaChars : '-'}</strong>
            </article>
          </div>

          <pre className={PRE_CLASS}>{result ? developerReplaceTestFormatJson(result.diagnostics) : '运行后展示 target_text 命中、正式匹配策略和字数变化。'}</pre>
        </section>

        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">模型原始 replace patch</strong>
          </div>
          <pre className={PRE_CLASS}>{result ? developerReplaceTestFormatJson(result.rawPatch) : '暂无 patch。'}</pre>
        </section>

        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">实际应用 patch</strong>
          </div>
          <pre className={PRE_CLASS}>{result ? developerReplaceTestFormatJson(result.appliedPatch) : '这里会显示传入正式 applyContentExpansionPatch 的 patch。'}</pre>
        </section>

        <section className={`${PANEL} col-span-full`}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">target_text 命中的原文块</strong>
          </div>
          <pre className={PRE_WIDE_CLASS}>{result?.diagnostics.matchedText || 'target_text 未命中时这里为空。'}</pre>
        </section>

        <section className={`${PANEL} col-span-full`}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">模拟应用后的正文</strong>
          </div>
          <pre className={PRE_WIDE_CLASS}>{result?.nextContent || result?.applyError || '测试结果只在这里预览，不会写入真实正文。'}</pre>
        </section>
      </div>
    </div>
  );
}

export default ContentExpansionReplaceTestPage;
