import { useEffect, useMemo, useRef, useState } from 'react';
import { isLibreOfficeRequiredMessage, ToolbarArrowLeftIcon, ToolbarArrowRightIcon, ToolbarDocumentIcon, useDocumentParseNotice, useToast } from '../../../shared/ui';
import type { WorkflowActionGroup } from '../../../shared/ui/primitives';
import type { DuplicateAnalysisStatus, DuplicateAnalysisTabId, DuplicateCheckStep, DuplicateCheckTaskState, DuplicateCheckWorkspaceState, DuplicateContentAnalysisState, DuplicateImageAnalysisState, DuplicateMetadataAnalysisState, DuplicateOutlineAnalysisState, LocalFileSelection } from '../../../shared/types';
import { hasExportableDuplicateResults } from '../exportState';
import { Badge, Button, Card, PageHeader, WorkflowActionBar } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';

const guideItems = [
  '同设备、同用户、同一个 WPS 账号、时间相近等问题，一秒锁定。',
  '可选上传招标文件，多份投标文件都引用了招标文件中的内容，不算重复。',
  '图片基于哈希校验，只能识别同一张图片，截图、压缩等相似图片筛不出来。',
];

const dimensions = [
  { title: '元数据', text: '检查设备、账号、编辑时间、作者等隐藏信息。' },
  { title: '目录', text: '比对章节结构和标题顺序，识别模板化复制。' },
  { title: '正文', text: '筛查段落、表格和关键描述的重复内容。' },
  { title: '图片', text: '对原图做哈希校验，定位完全一致的图片。' },
];

const analysisTabs: Array<{
  id: DuplicateAnalysisTabId;
  label: string;
}> = [
  { id: 'metadata', label: '元数据' },
  { id: 'outline', label: '目录' },
  { id: 'content', label: '正文' },
  { id: 'image', label: '图片' },
];

const defaultAnalysisTab: DuplicateAnalysisTabId = 'metadata';
const steps: DuplicateCheckStep[] = ['upload', 'analysis'];
const stepLabels: Record<DuplicateCheckStep, string> = {
  upload: '选择标书',
  analysis: '查重结果',
};

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const PAGE_TITLE = 'flex items-center justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch';
const ANALYSIS_EMPTY = 'grid min-h-0 content-center justify-items-center p-10 text-center';
const ANALYSIS_EMPTY_TITLE = 'text-xl text-ink';
const ANALYSIS_EMPTY_TEXT = 'mt-2.5 mb-0 leading-[1.7] text-ink-secondary';
const METADATA_CELL = 'min-w-[220px] max-w-[320px] whitespace-pre-wrap break-words border-b border-r border-line px-3.5 py-3 text-left align-top text-[13px] leading-[1.55] tabular-nums text-ink-secondary [overflow-wrap:anywhere]';
const METADATA_HEAD = 'sticky top-0 z-[2] bg-surface-subtle font-extrabold text-ink';
const METADATA_ROW_HEAD = 'sticky left-0 z-[1] min-w-[160px] bg-surface-subtle font-extrabold text-ink';
const ANALYSIS_TAB = 'grid min-h-[86px] gap-2.5 px-5 py-4 text-left transition-colors';
const FILE_BADGE = 'min-w-[26px] justify-center rounded-full px-[7px] text-xs font-black tabular-nums';
const SENTENCE_LIST = 'grid min-h-0 content-start gap-2.5 overflow-auto p-3';
const SENTENCE_ITEM = 'grid grid-cols-[minmax(0,1fr)_auto] gap-3.5 rounded-lg border border-line bg-surface-subtle px-3.5 py-3 transition-colors hover:border-brand/30 hover:bg-surface';
const SENTENCE_TEXT = 'm-0 min-w-0 max-w-none break-words text-[13px] leading-[1.7] text-ink [overflow-wrap:anywhere]';
const SENTENCE_COPY = 'ml-2.5 inline-flex h-[26px] rounded-[9px] px-2.5 align-[1px] text-xs font-extrabold text-ink-secondary hover:border-brand/30 hover:bg-brand-subtle hover:text-brand';
const FILE_BADGES = 'flex min-w-[92px] flex-wrap content-start justify-end gap-1.5';
const MATCH_PANEL = 'grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3.5 overflow-hidden p-[18px]';
const MATCH_CARD_HEAD = 'flex items-center justify-between gap-3 border-b border-line px-4 py-3.5';
const ANALYSIS_STATUS_TONE: Record<DuplicateAnalysisStatus, 'neutral' | 'brand' | 'success' | 'danger'> = {
  pending: 'neutral',
  running: 'brand',
  success: 'success',
  error: 'danger',
};

function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', { hour12: false });
}

function FilePill({ file, onRemove, disabled = false }: { file: LocalFileSelection; onRemove: () => void; disabled?: boolean }) {
  return (
    <article className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="grid h-[46px] w-[46px] flex-[0_0_46px] place-items-center rounded-lg bg-brand-subtle text-xs font-black text-brand">
        {file.extension.replace('.', '').slice(0, 4).toUpperCase() || 'DOC'}
      </div>
      <div className="grid min-w-0 flex-1 gap-1">
        <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-ink" title={file.file_name}>{file.file_name}</strong>
        <span className="text-[13px] tabular-nums text-ink-secondary">{formatFileSize(file.size)} · {formatDate(file.modified_at)}</span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRemove}
        aria-label={`删除 ${file.file_name}`}
        disabled={disabled}
        className="shrink-0 rounded-full bg-[var(--status-danger-bg)] px-2.5 font-bold text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]"
      >
        删除
      </Button>
    </article>
  );
}

function statusLabel(status: DuplicateAnalysisStatus) {
  if (status === 'running') return '分析中';
  if (status === 'success') return '已完成';
  if (status === 'error') return '有错误';
  return '待分析';
}

function progressText(progress?: { completed: number; total: number }) {
  if (!progress?.total) return '0/0';
  return `${progress.completed}/${progress.total}`;
}

function fileIndexLabel(index: number) {
  let value = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return label;
}

function buildFileLabelMap(files: LocalFileSelection[]) {
  return new Map(files.map((file, index) => [file.id, fileIndexLabel(index)]));
}

function formatDuplicateSentenceText(normalized: string, sentence: string) {
  const text = normalized || sentence;
  return text.length > 600 ? `${text.slice(0, 600)}...` : text;
}

function formatImageLocationSentence(value: string) {
  return value.length > 72 ? `${value.slice(0, 72)}...` : value;
}

function createDuplicateCheckSignature(files: LocalFileSelection[]) {
  const source = files
    .map((file) => `${file.file_path}|${file.size}|${file.modified_at}`)
    .join('\n');
  const bytes = new TextEncoder().encode(source);
  const words = new Uint32Array(80);
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const bitLength = bytes.length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 4, bitLength, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4, false);
    for (let index = 16; index < 80; index += 1) {
      words[index] = rotateLeft(words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let index = 0; index < 80; index += 1) {
      let f = 0;
      let k = 0;
      if (index < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (index < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = (rotateLeft(a, 5) + f + e + k + words[index]) >>> 0;
      e = d;
      d = c;
      c = rotateLeft(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  return [h0, h1, h2, h3, h4].map((value) => value.toString(16).padStart(8, '0')).join('');
}

function rotateLeft(value: number, bits: number) {
  return (value << bits) | (value >>> (32 - bits));
}

function DuplicateFileCodeBar({ files }: { files: LocalFileSelection[] }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-0.5" aria-label="投标文件编号">
      {files.map((file, index) => (
        <span
          key={file.id}
          title={file.file_name}
          className="inline-flex max-w-[280px] flex-[0_0_auto] items-center gap-2 overflow-hidden whitespace-nowrap rounded-full border border-line bg-surface px-2.5 py-[7px] text-xs text-ink-secondary"
        >
          <Badge tone="brand" className={FILE_BADGE}>{fileIndexLabel(index)}</Badge>
          <span className="overflow-hidden text-ellipsis">{file.file_name}</span>
        </span>
      ))}
    </div>
  );
}

function PaginationControls({ page, pageSize, total, onPageChange }: { page: number; pageSize: number; total: number; onPageChange: (page: number) => void }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs tabular-nums text-ink-secondary">
      <span>第 {Math.min(page, totalPages)} / {totalPages} 页，共 {total} 条</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="rounded-full px-3" onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page <= 1}>上一页</Button>
        <Button variant="outline" size="sm" className="rounded-full px-3" onClick={() => onPageChange(Math.min(totalPages, page + 1))} disabled={page >= totalPages}>下一页</Button>
      </div>
    </div>
  );
}

function DuplicateMetadataPane({ analysis, bidFiles }: { analysis?: DuplicateMetadataAnalysisState; bidFiles: LocalFileSelection[] }) {
  const isRunning = analysis?.status === 'running';
  const isDone = analysis?.status === 'success' || analysis?.status === 'error';
  const rows = analysis?.rows || [];
  const files = analysis?.files?.length ? analysis.files : bidFiles.map((file) => ({ file_id: file.id, file_name: file.file_name, status: 'pending' as const, metadata: [] }));

  return (
    <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-3.5 overflow-hidden p-[18px]">
      <div className="grid grid-cols-2 gap-3">
        <article className="grid gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5">
          <span className="text-xs text-ink-secondary">正文内容提取</span>
          <strong className="text-xl tabular-nums text-ink">{progressText(analysis?.contentExtraction)}</strong>
          <small className="text-xs text-ink-secondary">{statusLabel(analysis?.contentExtraction?.status || 'pending')}</small>
        </article>
        <article className="grid gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5">
          <span className="text-xs text-ink-secondary">元数据提取</span>
          <strong className="text-xl tabular-nums text-ink">{progressText(analysis?.metadataExtraction)}</strong>
          <small className="text-xs text-ink-secondary">{statusLabel(analysis?.metadataExtraction?.status || 'pending')}</small>
        </article>
      </div>

      {!analysis && (
        <div className={ANALYSIS_EMPTY}>
          <strong className={ANALYSIS_EMPTY_TITLE}>等待启动元数据分析</strong>
          <p className={ANALYSIS_EMPTY_TEXT}>首次进入查重结果后，会自动并发执行正文内容提取和投标文件元数据提取。</p>
        </div>
      )}

      {analysis && !rows.length && (
        <div className={ANALYSIS_EMPTY}>
          <strong className={ANALYSIS_EMPTY_TITLE}>{isRunning ? '正在提取元数据' : '暂无可对比元数据'}</strong>
          <p className={ANALYSIS_EMPTY_TEXT}>{analysis.message || '请稍候，文件较多时需要一定时间。'}</p>
        </div>
      )}

      {rows.length > 0 && (
        <div className="min-h-0 overflow-auto rounded-lg border border-line bg-surface">
          <table className="w-max min-w-full border-separate border-spacing-0 text-left">
            <thead>
              <tr>
                <th className={cn(METADATA_CELL, METADATA_HEAD, 'left-0 z-[3] min-w-[160px]')}>元数据项</th>
                {files.map((file) => <th key={file.file_id} title={file.file_name} className={cn(METADATA_CELL, METADATA_HEAD)}>{file.file_name}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th className={cn(METADATA_CELL, METADATA_ROW_HEAD)}>{row.label}</th>
                  {files.map((file) => {
                    const duplicated = row.duplicate_file_ids.includes(file.file_id);
                    const sameDay = row.same_day_file_ids?.includes(file.file_id);
                    return (
                      <td
                        key={file.file_id}
                        className={cn(
                          METADATA_CELL,
                          duplicated
                            ? 'bg-[var(--status-danger-bg)] font-extrabold text-[var(--status-danger)]'
                            : sameDay
                              ? 'bg-[var(--status-warning-bg)] font-extrabold text-[var(--status-warning)]'
                              : undefined,
                        )}
                      >
                        {row.values[file.file_id] || '-'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isDone && analysis?.contentFiles?.some((file) => file.status === 'error') && (
        <p className="m-0 text-[13px] leading-[1.7] text-[var(--status-danger)]">部分文件正文提取失败，可重新选择文件后再分析。</p>
      )}
    </div>
  );
}

function DuplicateOutlinePane({ analysis, bidFiles }: { analysis?: DuplicateOutlineAnalysisState; bidFiles: LocalFileSelection[] }) {
  const { showToast } = useToast();
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const labelMap = useMemo(() => buildFileLabelMap(bidFiles), [bidFiles]);
  const files = analysis?.files || [];
  const successfulFiles = files.filter((file) => file.status === 'success');
  const duplicateGroups = analysis?.duplicateGroups || [];
  const totalPages = Math.max(1, Math.ceil(duplicateGroups.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = duplicateGroups.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => setPage(1), [duplicateGroups.length]);

  function getOutlineGroupText(group: DuplicateOutlineAnalysisState['duplicateGroups'][number]) {
    const firstPath = group.file_ids.map((fileId) => group.paths[fileId]?.[0]).find(Boolean);
    return group.type === 'duplicate' && firstPath ? firstPath : group.title || firstPath || '未识别目录';
  }

  async function handleCopyOutline(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制重复目录', 'success');
    } catch {
      showToast('复制重复目录失败', 'error');
    }
  }

  if (!analysis) {
    return <div className={ANALYSIS_EMPTY}><strong className={ANALYSIS_EMPTY_TITLE}>等待目录分析</strong><p className={ANALYSIS_EMPTY_TEXT}>元数据提取完成后会自动开始目录分析。</p></div>;
  }

  return (
    <div className={MATCH_PANEL}>
      <DuplicateFileCodeBar files={bidFiles} />
      {duplicateGroups.length ? (
        <Card className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <div className={MATCH_CARD_HEAD}>
            <strong className="text-[15px] text-ink">重复目录</strong>
            <span className="text-xs tabular-nums text-ink-secondary">{analysis.message} · 已排除招标目录 {analysis.tenderMatchedItemCount} 项</span>
          </div>
          <div className={SENTENCE_LIST}>
            {pageItems.map((group) => {
              const text = getOutlineGroupText(group);
              return (
                <article key={group.id} className={SENTENCE_ITEM}>
                  <div className="min-w-0">
                    <p className={cn(SENTENCE_TEXT, 'font-extrabold')}>
                      {text}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={SENTENCE_COPY}
                        onClick={() => void handleCopyOutline(text)}
                        aria-label="复制重复目录"
                      >
                        复制
                      </Button>
                    </p>
                  </div>
                  <div className={FILE_BADGES}>
                    {group.file_ids.map((fileId) => {
                      const count = group.paths[fileId]?.length || group.item_ids[fileId]?.length || 1;
                      return (
                        <span key={fileId} title={bidFiles.find((file) => file.id === fileId)?.file_name || fileId}>
                          <Badge tone="brand" className={FILE_BADGE}>
                            {labelMap.get(fileId) || '?'}{count > 1 ? ` x${count}` : ''}
                          </Badge>
                        </span>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
          <PaginationControls page={currentPage} pageSize={pageSize} total={duplicateGroups.length} onPageChange={setPage} />
        </Card>
      ) : (
        <div className={ANALYSIS_EMPTY}>
          <strong className={ANALYSIS_EMPTY_TITLE}>{analysis.status === 'running' ? '正在分析目录' : '未发现重复目录'}</strong>
          <p className={ANALYSIS_EMPTY_TEXT}>{analysis.status === 'running' ? analysis.message : successfulFiles.length > 0 ? '未发现投标文件之间的目录重复；来自招标文件的目录项已自动排除。' : '暂无可用目录结果。'}</p>
        </div>
      )}
    </div>
  );
}

function DuplicateContentPane({ analysis, bidFiles }: { analysis?: DuplicateContentAnalysisState; bidFiles: LocalFileSelection[] }) {
  const { showToast } = useToast();
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const labelMap = useMemo(() => buildFileLabelMap(bidFiles), [bidFiles]);
  const duplicateSentences = analysis?.duplicateSentences || [];
  const totalPages = Math.max(1, Math.ceil(duplicateSentences.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = duplicateSentences.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => setPage(1), [duplicateSentences.length]);

  async function handleCopySentence(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制重复句子', 'success');
    } catch {
      showToast('复制重复句子失败', 'error');
    }
  }

  if (!analysis) {
    return <div className={ANALYSIS_EMPTY}><strong className={ANALYSIS_EMPTY_TITLE}>等待正文比对</strong><p className={ANALYSIS_EMPTY_TEXT}>正文内容提取完成后会自动开始句子级比对。</p></div>;
  }

  return (
    <div className={MATCH_PANEL}>
      <DuplicateFileCodeBar files={bidFiles} />
      {duplicateSentences.length ? (
        <Card className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <div className={MATCH_CARD_HEAD}>
            <strong className="text-[15px] text-ink">重复句子</strong>
            <span className="text-xs tabular-nums text-ink-secondary">{analysis.message} · 已排除招标引用 {analysis.tenderMatchedSentenceCount} 句</span>
          </div>
          <div className={SENTENCE_LIST}>
            {pageItems.map((item) => (
              <article key={item.id} className={SENTENCE_ITEM}>
                <div className="min-w-0">
                  <p className={SENTENCE_TEXT}>
                    {formatDuplicateSentenceText(item.normalized, item.sentence)}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={SENTENCE_COPY}
                      onClick={() => void handleCopySentence(item.sentence || item.normalized)}
                      aria-label="复制重复句子"
                    >
                      复制
                    </Button>
                  </p>
                </div>
                <div className={FILE_BADGES}>
                  {item.file_ids.map((fileId) => (
                    <span key={fileId} title={bidFiles.find((file) => file.id === fileId)?.file_name || fileId}>
                      <Badge tone="brand" className={FILE_BADGE}>
                        {labelMap.get(fileId) || '?'}{item.occurrences[fileId] > 1 ? ` x${item.occurrences[fileId]}` : ''}
                      </Badge>
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </div>
          <PaginationControls page={currentPage} pageSize={pageSize} total={duplicateSentences.length} onPageChange={setPage} />
        </Card>
      ) : (
        <div className={ANALYSIS_EMPTY}>
          <strong className={ANALYSIS_EMPTY_TITLE}>{analysis.status === 'running' ? '正在比对正文' : '未发现重复句子'}</strong>
          <p className={ANALYSIS_EMPTY_TEXT}>{analysis.status === 'running' ? analysis.message : '未发现投标文件之间的重复句子；引用招标文件的句子已自动排除。'}</p>
        </div>
      )}
    </div>
  );
}

function DuplicateImagePane({ analysis, bidFiles }: { analysis?: DuplicateImageAnalysisState; bidFiles: LocalFileSelection[] }) {
  const { showToast } = useToast();
  const [page, setPage] = useState(1);
  const pageSize = 24;
  const labelMap = useMemo(() => buildFileLabelMap(bidFiles), [bidFiles]);
  const duplicateImages = analysis?.duplicateImages || [];
  const totalPages = Math.max(1, Math.ceil(duplicateImages.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = duplicateImages.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => setPage(1), [duplicateImages.length]);

  async function handleCopyImageLocation(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制定位线索', 'success');
    } catch {
      showToast('复制定位线索失败', 'error');
    }
  }

  if (!analysis) {
    return <div className={ANALYSIS_EMPTY}><strong className={ANALYSIS_EMPTY_TITLE}>等待图片比对</strong><p className={ANALYSIS_EMPTY_TEXT}>正文内容提取完成后会自动按图片 hash 比对。</p></div>;
  }

  return (
    <div className={MATCH_PANEL}>
      <DuplicateFileCodeBar files={bidFiles} />
      {duplicateImages.length ? (
        <Card className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <div className={MATCH_CARD_HEAD}>
            <strong className="text-[15px] text-ink">重复图片</strong>
            <span className="text-xs tabular-nums text-ink-secondary">{analysis.message} · 共识别 {analysis.totalImageCount} 张图片</span>
          </div>
          <div className="grid min-h-0 content-start grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 overflow-auto p-3">
            {pageItems.map((item) => {
              const locationEntries = item.file_ids.flatMap((fileId) => {
                const location = item.locations?.[fileId]?.[0];
                return location ? [{ fileId, location }] : [];
              });
              return (
                <article key={item.id} className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle p-3">
                  <div className="grid aspect-[4/3] place-items-center overflow-hidden rounded-lg border border-line bg-surface">
                    <img className="h-full w-full object-contain" src={item.preview_url} alt={`重复图片 ${item.hash.slice(0, 10)}`} loading="lazy" />
                  </div>
                  <strong className="text-xs text-ink-secondary">Hash {item.hash.slice(0, 12)}</strong>
                  <div className={FILE_BADGES}>
                    {item.file_ids.map((fileId) => (
                      <span key={fileId} title={bidFiles.find((file) => file.id === fileId)?.file_name || fileId}>
                        <Badge tone="brand" className={FILE_BADGE}>
                          {labelMap.get(fileId) || '?'}{item.occurrences[fileId] > 1 ? ` x${item.occurrences[fileId]}` : ''}
                        </Badge>
                      </span>
                    ))}
                  </div>
                  {locationEntries.length > 0 && (
                    <div className="grid gap-2 pt-0.5">
                      {locationEntries.map((entry) => (
                        <div key={entry.fileId} className="grid gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-[9px]">
                          <span className="text-xs font-extrabold leading-[1.5] text-ink">{labelMap.get(entry.fileId) || '?'}：{entry.location.directory || '未识别目录'}</span>
                          <p className="m-0 max-w-none text-xs leading-[1.55] text-ink-secondary" title={entry.location.previous_sentence || undefined}>前文：{entry.location.previous_sentence ? formatImageLocationSentence(entry.location.previous_sentence) : '未提取到图片前文'}</p>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="justify-self-start rounded-[9px] border border-brand/20 bg-brand-subtle px-2.5 text-xs font-extrabold text-brand hover:bg-brand-subtle/70 hover:text-brand disabled:border-line disabled:bg-surface-subtle disabled:text-ink-muted"
                            onClick={() => void handleCopyImageLocation(entry.location.previous_sentence)}
                            disabled={!entry.location.previous_sentence}
                          >
                            复制定位线索
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          <PaginationControls page={currentPage} pageSize={pageSize} total={duplicateImages.length} onPageChange={setPage} />
        </Card>
      ) : (
        <div className={ANALYSIS_EMPTY}>
          <strong className={ANALYSIS_EMPTY_TITLE}>{analysis.status === 'running' ? '正在比对图片' : '未发现重复图片'}</strong>
          <p className={ANALYSIS_EMPTY_TEXT}>{analysis.status === 'running' ? analysis.message : '未发现投标文件之间完全相同的图片。'}</p>
        </div>
      )}
    </div>
  );
}

function DuplicateAnalysisPane({ activeTab, onTabChange, metadataAnalysis, outlineAnalysis, contentAnalysis, imageAnalysis, bidFiles, analysisRunning, cancelingAnalysis, onRerun, onCancel }: { activeTab: DuplicateAnalysisTabId; onTabChange: (tab: DuplicateAnalysisTabId) => void; metadataAnalysis?: DuplicateMetadataAnalysisState; outlineAnalysis?: DuplicateOutlineAnalysisState; contentAnalysis?: DuplicateContentAnalysisState; imageAnalysis?: DuplicateImageAnalysisState; bidFiles: LocalFileSelection[]; analysisRunning: boolean; cancelingAnalysis: boolean; onRerun: () => void; onCancel: () => void }) {
  const activeItem = analysisTabs.find((item) => item.id === activeTab) || analysisTabs[0];
  const metadataStatus = metadataAnalysis?.status || 'pending';
  const metadataProgress = metadataAnalysis?.status === 'success' || metadataAnalysis?.status === 'error'
    ? 100
    : metadataAnalysis?.metadataExtraction?.total
      ? Math.round((metadataAnalysis.metadataExtraction.completed / metadataAnalysis.metadataExtraction.total) * 100)
      : 0;
  const hasEmbeddedPanel = activeItem.id === 'metadata' || activeItem.id === 'outline' || activeItem.id === 'content' || activeItem.id === 'image';

  return (
    <Card className="row-span-full grid h-full min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-[18px] p-6 max-[860px]:h-auto max-[860px]:min-h-full max-[860px]:p-[18px]">
      <div className={cn(PAGE_TITLE, 'min-h-[58px]')}>
        <div>
          <span className={SECTION_KICKER}>STEP 02</span>
          <h2 className="mt-2 text-[28px] font-bold tracking-[-0.035em] text-ink">查重结果</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {analysisRunning && (
            <Button variant="ghost" onClick={onCancel} disabled={cancelingAnalysis}>
              {cancelingAnalysis ? '正在取消...' : '取消分析'}
            </Button>
          )}
          <Button variant="secondary" onClick={onRerun} disabled={!bidFiles.length || analysisRunning}>
            {analysisRunning ? '分析中...' : '重新查重'}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-line bg-line max-[1100px]:grid-cols-2 max-[860px]:grid-cols-1" role="tablist" aria-label="标书查重维度">
        {analysisTabs.map((item) => {
          const isActive = item.id === activeTab;
          const status: DuplicateAnalysisStatus = item.id === 'metadata'
            ? metadataStatus
            : item.id === 'outline'
              ? outlineAnalysis?.status || 'pending'
              : item.id === 'content'
                ? contentAnalysis?.status || 'pending'
                : item.id === 'image'
                  ? imageAnalysis?.status || 'pending'
                  : 'pending';
          const progress = item.id === 'metadata'
            ? metadataProgress
            : item.id === 'outline'
              ? outlineAnalysis?.progress || 0
              : item.id === 'content'
                ? contentAnalysis?.progress || 0
                : item.id === 'image'
                  ? imageAnalysis?.progress || 0
                  : 0;
          const isRunning = status === 'running';

          return (
            <button
              type="button"
              className={cn(ANALYSIS_TAB, isActive ? 'bg-brand-subtle' : 'bg-surface hover:bg-surface-subtle')}
              role="tab"
              aria-selected={isActive}
              aria-controls={`duplicate-analysis-panel-${item.id}`}
              id={`duplicate-analysis-tab-${item.id}`}
              key={item.id}
              onClick={() => onTabChange(item.id)}
            >
              <span className="flex items-center justify-between gap-3">
                <strong className="text-xl text-ink">{item.label}</strong>
                <Badge tone={ANALYSIS_STATUS_TONE[status]} className="rounded-full">{statusLabel(status)}</Badge>
              </span>
              {status !== 'pending' && (
                <span className="block h-2 overflow-hidden rounded-full bg-brand-subtle" aria-label={`${item.label}分析进度 ${progress}%`}>
                  <span className="block h-full rounded-[inherit] bg-brand" style={{ width: `${progress}%` }} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        className={cn(
          'flex min-h-0 flex-col overflow-auto rounded-lg border border-line bg-surface p-[34px] max-[860px]:px-[22px] max-[860px]:py-[26px]',
          hasEmbeddedPanel
            ? 'justify-stretch overflow-hidden p-0 max-[860px]:px-0 max-[860px]:py-0'
            : 'justify-center',
        )}
        role="tabpanel"
        id={`duplicate-analysis-panel-${activeItem.id}`}
        aria-labelledby={`duplicate-analysis-tab-${activeItem.id}`}
      >
        {activeItem.id === 'metadata' ? (
          <DuplicateMetadataPane analysis={metadataAnalysis} bidFiles={bidFiles} />
        ) : activeItem.id === 'outline' ? (
          <DuplicateOutlinePane analysis={outlineAnalysis} bidFiles={bidFiles} />
        ) : activeItem.id === 'content' ? (
          <DuplicateContentPane analysis={contentAnalysis} bidFiles={bidFiles} />
        ) : activeItem.id === 'image' ? (
          <DuplicateImagePane analysis={imageAnalysis} bidFiles={bidFiles} />
        ) : (
          <>
            <span className={SECTION_KICKER}>{activeItem.label}</span>
            <h3 className="mt-3 mb-2.5 text-[28px] tracking-[-0.035em] text-ink">{activeItem.label}查重结果区域</h3>
            <p className="m-0 max-w-[620px] leading-[1.8] text-ink-secondary">这里先保留内容骨架，后续接入查重任务后展示分析日志、重复项列表和处理结果。</p>
          </>
        )}
      </div>
    </Card>
  );
}

function DuplicateCheckPage() {
  const [tenderFile, setTenderFile] = useState<LocalFileSelection | null>(null);
  const [tenderFiles, setTenderFiles] = useState<LocalFileSelection[]>([]);
  const [activeTenderFileId, setActiveTenderFileId] = useState('');
  const [bidFiles, setBidFiles] = useState<LocalFileSelection[]>([]);
  const [step, setStep] = useState<DuplicateCheckStep>('upload');
  const [activeAnalysisTab, setActiveAnalysisTab] = useState<DuplicateAnalysisTabId>(defaultAnalysisTab);
  const [metadataAnalysis, setMetadataAnalysis] = useState<DuplicateMetadataAnalysisState | undefined>();
  const [outlineAnalysis, setOutlineAnalysis] = useState<DuplicateOutlineAnalysisState | undefined>();
  const [contentAnalysis, setContentAnalysis] = useState<DuplicateContentAnalysisState | undefined>();
  const [imageAnalysis, setImageAnalysis] = useState<DuplicateImageAnalysisState | undefined>();
  const [analysisTask, setAnalysisTask] = useState<DuplicateCheckTaskState | undefined>();
  const analysisTaskRef = useRef<DuplicateCheckTaskState | undefined>(undefined);
  const [startingAnalysis, setStartingAnalysis] = useState(false);
  const [cancelingAnalysis, setCancelingAnalysis] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [busy, setBusy] = useState<'tender' | 'bid' | null>(null);
  const startedMetadataSignatureRef = useRef<string | null>(null);
  const currentAnalysisSignatureRef = useRef('');
  const hydratedRef = useRef(false);
  const documentParseNoticeIdsRef = useRef(new Set<string>());
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();

  function applyDuplicateCheckState(state: DuplicateCheckWorkspaceState) {
    const nextTenderFiles = Array.isArray(state.tenderFiles) ? state.tenderFiles : state.tenderFile ? [state.tenderFile] : [];
    setTenderFile(state.tenderFile || nextTenderFiles[0] || null);
    setTenderFiles(nextTenderFiles);
    setActiveTenderFileId((current) => (nextTenderFiles.some((file) => file.id === current) ? current : nextTenderFiles[0]?.id || ''));
    setBidFiles(Array.isArray(state.bidFiles) ? state.bidFiles : []);
    setStep(state.step === 'analysis' ? 'analysis' : 'upload');
    setActiveAnalysisTab(analysisTabs.some((item) => item.id === state.activeAnalysisTab) ? state.activeAnalysisTab as DuplicateAnalysisTabId : defaultAnalysisTab);
    setMetadataAnalysis(state.metadataAnalysis);
    setOutlineAnalysis(state.outlineAnalysis);
    setContentAnalysis(state.contentAnalysis);
    setImageAnalysis(state.imageAnalysis);
    setAnalysisTask(state.analysisTask);
  }

  const totalSize = useMemo(() => bidFiles.reduce((sum, file) => sum + file.size, tenderFiles.reduce((tenderSum, file) => tenderSum + file.size, 0)), [bidFiles, tenderFiles]);
  const isAnalysisRunning = startingAnalysis
    || analysisTask?.status === 'running'
    || (!analysisTask && (
      metadataAnalysis?.status === 'running'
      || outlineAnalysis?.status === 'running'
      || contentAnalysis?.status === 'running'
      || imageAnalysis?.status === 'running'
    ));
  const canGoNext = bidFiles.length > 0;
  const activeIndex = steps.indexOf(step);
  const isNextDisabled = activeIndex >= steps.length - 1 || !canGoNext;
  const nextTooltip = activeIndex >= steps.length - 1
    ? '当前已经是最后一步'
    : canGoNext
      ? `进入${stepLabels[steps[activeIndex + 1]]}`
      : '请先上传至少一份投标文件';

  useEffect(() => {
    let canceled = false;

    void window.yibiao?.duplicateCheck.loadState()
      .then((state) => {
        if (canceled || !state) return;
        applyDuplicateCheckState(state);
      })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '读取标书查重缓存失败', 'error');
      })
      .finally(() => {
        if (!canceled) {
          hydratedRef.current = true;
        }
      });

    return () => {
      canceled = true;
    };
  }, [showToast]);

  useEffect(() => {
    if (!hydratedRef.current) return;

    void window.yibiao?.duplicateCheck.saveUiState({ step, activeAnalysisTab })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '保存标书查重页面状态失败', 'error');
      });
  }, [activeAnalysisTab, showToast, step]);

  useEffect(() => {
    const unsubscribe = window.yibiao?.tasks?.onTaskEvent<unknown, unknown, DuplicateCheckWorkspaceState>((event) => {
      if (!event?.duplicateCheck) return;
      const eventSignature = event.duplicateCheck.metadataAnalysis?.signature
        || event.duplicateCheck.outlineAnalysis?.signature
        || event.duplicateCheck.contentAnalysis?.signature
        || event.duplicateCheck.imageAnalysis?.signature;
      if (eventSignature && eventSignature !== currentAnalysisSignatureRef.current) return;
      setStartingAnalysis(false);
      event.duplicateCheck.metadataAnalysis?.contentFiles?.forEach((file) => {
        const noticeId = `content:${file.file_id}`;
        if (file.status === 'error'
          && isLibreOfficeRequiredMessage(file.error)
          && !documentParseNoticeIdsRef.current.has(noticeId)) {
          documentParseNoticeIdsRef.current.add(noticeId);
          showDocumentParseNotice(file.error);
        }
      });
      setMetadataAnalysis(event.duplicateCheck.metadataAnalysis);
      setOutlineAnalysis(event.duplicateCheck.outlineAnalysis);
      setContentAnalysis(event.duplicateCheck.contentAnalysis);
      setImageAnalysis(event.duplicateCheck.imageAnalysis);
      setAnalysisTask(event.duplicateCheck.analysisTask);
      if (event.duplicateCheck.analysisTask?.status !== 'running') {
        setCancelingAnalysis(false);
      }
    });
    window.yibiao?.tasks?.getActiveTasks().catch((error) => {
      console.warn('获取标书查重后台任务状态失败', error);
    });
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    if (!isAnalysisRunning) return undefined;
    let active = true;
    let refreshing = false;

    const refreshAnalysisState = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await window.yibiao?.duplicateCheck.loadState();
        if (!active || !next) return;
        const nextSignature = (next.metadataAnalysis as DuplicateMetadataAnalysisState | undefined)?.signature
          || (next.outlineAnalysis as DuplicateOutlineAnalysisState | undefined)?.signature
          || (next.contentAnalysis as DuplicateContentAnalysisState | undefined)?.signature
          || (next.imageAnalysis as DuplicateImageAnalysisState | undefined)?.signature;
        if (nextSignature && nextSignature !== currentAnalysisSignatureRef.current) return;
        const nextTask = next.analysisTask as DuplicateCheckTaskState | undefined;
        const currentTask = analysisTaskRef.current;
        if (currentTask?.task_id && currentTask.task_id === nextTask?.task_id) {
          const currentUpdatedAt = Date.parse(currentTask.updated_at || '');
          const nextUpdatedAt = Date.parse(nextTask.updated_at || '');
          if (Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt) return;
        }

        setMetadataAnalysis(next.metadataAnalysis as DuplicateMetadataAnalysisState | undefined);
        setOutlineAnalysis(next.outlineAnalysis as DuplicateOutlineAnalysisState | undefined);
        setContentAnalysis(next.contentAnalysis as DuplicateContentAnalysisState | undefined);
        setImageAnalysis(next.imageAnalysis as DuplicateImageAnalysisState | undefined);
        setAnalysisTask(nextTask);
        if (nextTask && nextTask.status !== 'running') {
          setStartingAnalysis(false);
          setCancelingAnalysis(false);
        }
      } catch {
        // SSE remains the primary channel. A later poll retries the persisted state read.
      } finally {
        refreshing = false;
      }
    };

    void refreshAnalysisState();
    const timer = window.setInterval(() => { void refreshAnalysisState(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAnalysisRunning]);

  const currentAnalysisSignature = useMemo(() => {
    const files: LocalFileSelection[] = [...tenderFiles, ...bidFiles];
    return createDuplicateCheckSignature(files);
  }, [bidFiles, tenderFiles]);
  const hasExportableCurrentResult = useMemo(
    () => hasExportableDuplicateResults({
      metadataAnalysis,
      outlineAnalysis,
      contentAnalysis,
      imageAnalysis,
      signature: currentAnalysisSignature,
    }),
    [contentAnalysis, currentAnalysisSignature, imageAnalysis, metadataAnalysis, outlineAnalysis],
  );

  useEffect(() => {
    currentAnalysisSignatureRef.current = currentAnalysisSignature;
  }, [currentAnalysisSignature]);

  analysisTaskRef.current = analysisTask;

  const startDuplicateAnalysis = (force = false) => {
    if (!bidFiles.length) {
      showToast('请先上传至少一份投标文件', 'info');
      return;
    }
    if (force) {
      startedMetadataSignatureRef.current = null;
    }
    startedMetadataSignatureRef.current = currentAnalysisSignature;
    setCancelingAnalysis(false);
    setStartingAnalysis(true);
    void window.yibiao?.tasks?.startDuplicateAnalysis({ tenderFile: tenderFiles[0] || null, tenderFiles, bidFiles, force })
      .then(() => {
        showToast(force ? '标书查重重新分析任务已在后台启动' : '标书查重分析任务已在后台启动', 'success');
      })
      .catch((error) => {
        startedMetadataSignatureRef.current = null;
        setStartingAnalysis(false);
        const message = error instanceof Error ? error.message : '启动元数据分析失败';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, 'error');
      });
  };

  const cancelDuplicateAnalysis = () => {
    if (!isAnalysisRunning || cancelingAnalysis) return;
    setCancelingAnalysis(true);
    void window.yibiao?.tasks?.cancelTask('duplicate-analysis', '用户取消标书查重分析任务')
      .then(() => {
        showToast('已请求取消查重分析，等待服务端停止', 'info');
      })
      .catch((error) => {
        setCancelingAnalysis(false);
        showToast(error instanceof Error ? error.message : '取消查重分析失败', 'error');
      });
  };

  useEffect(() => {
    if (step !== 'analysis' || !bidFiles.length) return;
    if (analysisTask?.status === 'running') return;
    if (analysisTask?.status === 'error' && metadataAnalysis?.signature === currentAnalysisSignature) return;
    if (metadataAnalysis?.status === 'success'
      && metadataAnalysis.signature
      && outlineAnalysis?.status === 'success'
      && contentAnalysis?.status === 'success'
      && imageAnalysis?.status === 'success') return;
    if (startedMetadataSignatureRef.current === currentAnalysisSignature) return;
    startDuplicateAnalysis(false);
  }, [analysisTask?.status, bidFiles, contentAnalysis?.status, currentAnalysisSignature, imageAnalysis?.status, metadataAnalysis?.signature, metadataAnalysis?.status, outlineAnalysis?.status, showToast, step, tenderFiles]);

  const selectFiles = async (multiple: boolean) => {
    const selector = window.yibiao?.file?.selectDuplicateCheckFiles;
    if (typeof selector !== 'function') {
      throw new Error('文件选择接口尚未加载，请重启应用后重试');
    }
    return selector({ multiple });
  };

  const persistSelectedFiles = async (nextTenderFiles: LocalFileSelection[], nextBidFiles: LocalFileSelection[], nextStep: DuplicateCheckStep = step) => {
    const saver = window.yibiao?.duplicateCheck?.saveFiles;
    if (typeof saver !== 'function') {
      throw new Error('标书查重缓存接口尚未加载，请重启应用后重试');
    }
    const state = await saver({ tenderFile: nextTenderFiles[0] || null, tenderFiles: nextTenderFiles, bidFiles: nextBidFiles, step: nextStep, activeAnalysisTab });
    applyDuplicateCheckState(state);
    setStartingAnalysis(false);
    startedMetadataSignatureRef.current = null;
    return state;
  };

  const uploadTenderFile = async () => {
    if (isAnalysisRunning) {
      showToast('标书查重分析正在运行，请完成后再调整文件', 'info');
      return;
    }
    try {
      setBusy('tender');
      const result = await selectFiles(true);
      if (!result?.success || !result.files?.length) {
        const message = result?.message || '未选择招标文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }
      await persistSelectedFiles(result.files, bidFiles);
      showToast(`已选择 ${result.files.length} 份招标文件，暂不执行解析`, 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '选择招标文件失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const uploadBidFiles = async () => {
    if (isAnalysisRunning) {
      showToast('标书查重分析正在运行，请完成后再调整文件', 'info');
      return;
    }
    try {
      setBusy('bid');
      const result = await selectFiles(true);
      if (!result?.success || !result.files?.length) {
        const message = result?.message || '未选择投标文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }

      const exists = new Set(bidFiles.map((file) => file.file_path));
      const nextFiles = result.files.filter((file) => !exists.has(file.file_path));
      if (nextFiles.length < result.files.length) {
        showToast('已跳过重复选择的投标文件', 'info');
      }
      if (nextFiles.length > 0) {
        await persistSelectedFiles(tenderFiles, [...bidFiles, ...nextFiles]);
        showToast('投标文件已加入，暂不执行解析', 'success');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '选择投标文件失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const resetFiles = () => {
    if (isAnalysisRunning) {
      showToast('标书查重分析正在运行，请完成后再重置文件', 'info');
      return;
    }
    void window.yibiao?.duplicateCheck.clear()
      .then((result) => {
        if (result?.state) applyDuplicateCheckState(result.state);
        setStartingAnalysis(false);
        startedMetadataSignatureRef.current = null;
        showToast('已重置上传列表', 'success');
      })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '清空标书查重缓存失败', 'error');
      });
  };

  const exportDuplicateResultsExcel = async () => {
    const exporter = window.yibiao?.duplicateCheck?.exportExcel;
    if (typeof exporter !== 'function') {
      showToast('标书查重结果导出接口尚未加载，请重启应用后重试', 'error');
      return;
    }
    setExportingExcel(true);
    try {
      const { blob, fileName } = await exporter({ signature: currentAnalysisSignature });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast('标书查重结果已开始下载', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '标书查重结果导出失败', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const switchStep = (nextStep: DuplicateCheckStep) => {
    setStep(nextStep);
  };

  const goToOffset = (offset: number) => {
    const nextStep = steps[activeIndex + offset];
    if (!nextStep) return;
    switchStep(nextStep);
  };

  const toolbarGroups: WorkflowActionGroup[] = [
    ...(step === 'analysis' ? [{
      id: 'duplicate-check-export',
      actions: [{
        id: 'export-excel',
        label: exportingExcel ? '导出中...' : '导出 Excel',
        icon: <ToolbarDocumentIcon />,
        variant: 'success' as const,
        disabled: isAnalysisRunning || exportingExcel || !hasExportableCurrentResult,
        tooltip: isAnalysisRunning
          ? '请等待当前查重任务结束后再导出'
          : !hasExportableCurrentResult
            ? '没有当前文件集合对应的可导出结果'
            : '导出当前元数据、目录、正文和图片查重结果',
        onClick: () => { void exportDuplicateResultsExcel(); },
      }],
    }] : []),
    {
      id: 'duplicate-check-reset',
      actions: [
        {
          id: 'reset',
          label: '重置',
          variant: 'danger',
          disabled: isAnalysisRunning,
          tooltip: '清空当前标书查重流程',
          onClick: resetFiles,
        },
        {
          id: 'home',
          label: '首页',
          variant: step === 'upload' ? 'primary' : 'secondary',
          tooltip: '回到选择标书',
          onClick: () => switchStep('upload'),
        },
      ],
    },
    {
      id: 'duplicate-check-navigation',
      actions: [
        {
          id: 'previous-step',
          label: '上一步',
          icon: <ToolbarArrowLeftIcon />,
          disabled: activeIndex <= 0,
          tooltip: activeIndex <= 0 ? '当前已经是第一步' : `返回${stepLabels[steps[activeIndex - 1]]}`,
          onClick: () => goToOffset(-1),
        },
        {
          id: 'next-step',
          label: '下一步',
          icon: <ToolbarArrowRightIcon />,
          variant: 'primary',
          disabled: isNextDisabled,
          tooltip: nextTooltip,
          onClick: () => goToOffset(1),
        },
      ],
    },
  ];

  return (
    <div className={pageShell}>
      {step === 'upload' ? (
        <>
          <PageHeader
            title="标书查重 · 选择标书"
            subtitle="同设备、同用户、同 WPS 账号、时间相近等问题一秒锁定；可选上传招标文件以排除共同引用内容。"
            actions={(
              <div className="flex items-center gap-3 text-xs tabular-nums text-ink-secondary">
                <Badge tone="neutral">{tenderFiles.length ? `${tenderFiles.length} 份招标文件` : '未上传招标文件'}</Badge>
                <Badge tone="brand">{bidFiles.length} 份投标文件</Badge>
                <span>{formatFileSize(totalSize)}</span>
              </div>
            )}
          />
          <Card className="grid gap-4 px-[26px] pb-6 pt-[22px]">
            <div className="grid gap-3">
              <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_104px] items-center gap-4 rounded-lg border border-line bg-surface py-4 pl-[22px] pr-[18px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
                <div className="grid gap-[5px] max-[1100px]:grid-cols-[auto_1fr] max-[1100px]:items-center">
                  <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold tabular-nums text-brand">01</span>
                  <strong className="text-[19px] text-ink">招标文件</strong>
                  <small className="text-xs text-ink-secondary max-[1100px]:col-span-full">可选，可多份</small>
                </div>
                <div className="min-w-0">
                  {tenderFiles.length ? (
                    <div className="grid max-h-[172px] gap-2.5 overflow-auto pr-1">
                      {tenderFiles.map((file, index) => (
                        <button
                          key={file.file_path}
                          type="button"
                          className={cn(
                            'grid min-w-0 gap-1 rounded-lg border px-3 py-[9px] text-left transition-colors',
                            activeTenderFileId === file.id
                              ? 'border-brand/30 bg-brand-subtle'
                              : 'border-line bg-surface hover:border-brand/30',
                          )}
                          onClick={() => setActiveTenderFileId(file.id)}
                        >
                          <span className="text-xs font-extrabold text-brand">{`招标文件${index + 1}`}</span>
                          <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink">{file.file_name}</strong>
                        </button>
                      ))}
                      {tenderFiles.map((file) => (
                        <FilePill key={`pill-${file.file_path}`} file={file} disabled={isAnalysisRunning} onRemove={() => {
                          void persistSelectedFiles(tenderFiles.filter((item) => item.file_path !== file.file_path), bidFiles)
                            .catch((error) => showToast(error instanceof Error ? error.message : '移除招标文件失败', 'error'));
                        }} />
                      ))}
                    </div>
                  ) : (
                    <div className="min-h-12 rounded-lg border border-brand/20 bg-surface" />
                  )}
                </div>
                <Button size="lg" className="min-w-24 justify-self-end justify-center max-[1100px]:w-full" onClick={uploadTenderFile} disabled={busy !== null || isAnalysisRunning}>
                  {busy === 'tender' ? '选择中...' : tenderFiles.length ? '替换' : '上传'}
                </Button>
              </article>

              <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_104px] items-center gap-4 rounded-lg border border-line bg-surface py-4 pl-[22px] pr-[18px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
                <div className="grid gap-[5px] max-[1100px]:grid-cols-[auto_1fr] max-[1100px]:items-center">
                  <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold tabular-nums text-brand">02</span>
                  <strong className="text-[19px] text-ink">投标文件</strong>
                  <small className="text-xs text-ink-secondary max-[1100px]:col-span-full">必选，可多份</small>
                </div>
                <div className="min-w-0">
                  {bidFiles.length ? (
                    <div className="grid max-h-[172px] gap-2.5 overflow-auto pr-1">
                      {bidFiles.map((file) => (
                        <FilePill key={file.file_path} file={file} disabled={isAnalysisRunning} onRemove={() => {
                          void persistSelectedFiles(tenderFiles, bidFiles.filter((item) => item.file_path !== file.file_path))
                            .catch((error) => showToast(error instanceof Error ? error.message : '移除投标文件失败', 'error'));
                        }} />
                      ))}
                    </div>
                  ) : (
                    <div className="min-h-12 rounded-lg border border-brand/20 bg-surface" />
                  )}
                </div>
                <Button size="lg" className="min-w-24 justify-self-end justify-center max-[1100px]:w-full" onClick={uploadBidFiles} disabled={busy !== null || isAnalysisRunning}>
                  {busy === 'bid' ? '选择中...' : '上传'}
                </Button>
              </article>
            </div>
          </Card>

          <Card className="flex min-h-0 flex-col gap-[18px] overflow-auto px-[30px] pb-7 pt-[26px]">
            <div className={PAGE_TITLE}>
              <div>
                <strong className="mt-2 block text-[22px] tracking-[-0.025em] text-ink">多维度筛查重复项</strong>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3 max-[1100px]:grid-cols-2">
              {dimensions.map((item) => (
                <article key={item.title} className="min-h-[122px] rounded-lg border border-line bg-surface p-[18px]">
                  <strong className="text-lg text-ink">{item.title}</strong>
                  <p className="mt-2.5 leading-[1.7] text-ink-secondary">{item.text}</p>
                </article>
              ))}
            </div>

            <ul className="m-0 grid list-none gap-3 p-0">
              {guideItems.map((item) => (
                <li
                  key={item}
                  className="relative rounded-lg border border-line bg-surface py-3.5 pl-[42px] pr-4 text-ink-secondary before:absolute before:left-[18px] before:top-[18px] before:h-2.5 before:w-2.5 before:rounded-full before:bg-brand before:content-['']"
                >
                  {item}
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : (
        <DuplicateAnalysisPane activeTab={activeAnalysisTab} onTabChange={setActiveAnalysisTab} metadataAnalysis={metadataAnalysis} outlineAnalysis={outlineAnalysis} contentAnalysis={contentAnalysis} imageAnalysis={imageAnalysis} bidFiles={bidFiles} analysisRunning={isAnalysisRunning} cancelingAnalysis={cancelingAnalysis} onRerun={() => startDuplicateAnalysis(true)} onCancel={cancelDuplicateAnalysis} />
      )}

      <WorkflowActionBar groups={toolbarGroups} label="标书查重工具条" />
    </div>
  );
}

export default DuplicateCheckPage;
