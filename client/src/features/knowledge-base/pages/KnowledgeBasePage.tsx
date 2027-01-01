import { Profiler, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ArrowLeft, Folder, GripVertical, Search, Upload } from 'lucide-react';
import { isLibreOfficeRequiredMessage, MarkdownFullscreenViewer, MarkdownRenderer, useDocumentParseNotice, useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Badge, Button, DialogContent, Input, PageHeader, TextInputDialog } from '../../../shared/ui/primitives';
import { pageShell, panelCard, textAction, textActionDanger, toolbarBar } from '../../../shared/ui/patterns';
import type { KnowledgeAnalysisSnapshot, KnowledgeBaseIndex, KnowledgeBaseMigrationStatus, KnowledgeBaseSearchPage, KnowledgeBaseSearchResult, KnowledgeDocument, KnowledgeItem } from '../types';

declare global {
  interface Window {
    __knowledgeRenderDebugLogs?: Array<Record<string, unknown>>;
  }
}

const emptyIndex: KnowledgeBaseIndex = { folders: [], documents: [] };
const emptyDocuments: KnowledgeDocument[] = [];
const documentRenderBatchSize = 80;

const statusLabels: Record<KnowledgeDocument['status'], string> = {
  pending: '等待处理',
  copying: '复制文件',
  converting: '转换 Markdown',
  extracting: '提取条目',
  ready_for_matching: '待匹配',
  matching: '匹配段落',
  recovering: '补漏中',
  analyzing: 'AI 整理中',
  saving: '保存结果',
  success: '完成',
  error: '失败',
};

type RenderDebugKind = 'item-source' | 'document-markdown' | 'document-items';
type KnowledgeDropPosition = 'before' | 'after';
type KnowledgeDragPayload =
  | { kind: 'folder'; folderId: string }
  | { kind: 'document'; documentId: string; folderId: string };

interface KnowledgeDocumentDropTarget {
  documentId: string;
  position: KnowledgeDropPosition;
}

interface RenderDebugTrace {
  id: string;
  kind: RenderDebugKind;
  startedAt: number;
  documentId: string;
  documentName: string;
  itemId?: string;
  itemTitle?: string;
  contentLength: number;
  contentMetrics: Record<string, number>;
  longTasks: Array<Record<string, number | string>>;
  longTaskObserver?: PerformanceObserver;
  finished?: boolean;
}

let renderDebugSeq = 0;

const contentMetricKeys = [
  'chars',
  'lines',
  'htmlTags',
  'htmlTables',
  'htmlRows',
  'htmlCells',
  'markdownImages',
  'htmlImages',
  'importedAssets',
  'bareUrls',
  'markdownLinks',
] as const;

function nowMs() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function roundMs(value: number) {
  return Math.round(value * 10) / 10;
}

function countMatches(text: string, pattern: RegExp) {
  return (text.match(pattern) || []).length;
}

function collectContentMetrics(content: string) {
  const text = String(content || '');
  return {
    chars: text.length,
    lines: text ? text.split(/\r?\n/).length : 0,
    htmlTags: countMatches(text, /<[^>]+>/g),
    htmlTables: countMatches(text, /<table\b/gi),
    htmlRows: countMatches(text, /<tr\b/gi),
    htmlCells: countMatches(text, /<(?:td|th)\b/gi),
    markdownImages: countMatches(text, /!\[[^\]]*\]\([^)]*\)/g),
    htmlImages: countMatches(text, /<img\b/gi),
    importedAssets: countMatches(text, /yibiao-asset:\/\/imported-images/gi),
    bareUrls: countMatches(text, /\b(?:https?:\/\/|www\.)[^\s)）]+/gi),
    markdownLinks: countMatches(text, /\[[^\]]{0,200}\]\([^)]{1,500}\)/g),
  };
}

function collectItemsContentMetrics(items: KnowledgeItem[]) {
  const totals: Record<string, number> = Object.fromEntries(contentMetricKeys.map((key) => [key, 0]));
  let totalTitleChars = 0;
  let totalResumeChars = 0;
  let maxItemContentLength = 0;
  let maxItemId = '';
  let maxItemTitle = '';
  let itemsWithHtml = 0;
  let itemsWithTables = 0;
  let itemsWithImages = 0;
  let itemsWithImportedAssets = 0;
  let itemsWithBareUrls = 0;

  items.forEach((item) => {
    const content = String(item.content || '');
    const metrics = collectContentMetrics(content);
    contentMetricKeys.forEach((key) => {
      totals[key] += metrics[key];
    });
    totalTitleChars += String(item.title || '').length;
    totalResumeChars += String(item.resume || '').length;
    if (metrics.chars > maxItemContentLength) {
      maxItemContentLength = metrics.chars;
      maxItemId = item.id;
      maxItemTitle = item.title;
    }
    if (metrics.htmlTags) itemsWithHtml += 1;
    if (metrics.htmlTables) itemsWithTables += 1;
    if (metrics.markdownImages || metrics.htmlImages) itemsWithImages += 1;
    if (metrics.importedAssets) itemsWithImportedAssets += 1;
    if (metrics.bareUrls) itemsWithBareUrls += 1;
  });

  const metrics: Record<string, number> = {
    ...totals,
    itemCount: items.length,
    totalTitleChars,
    totalResumeChars,
    maxItemContentLength,
    itemsWithHtml,
    itemsWithTables,
    itemsWithImages,
    itemsWithImportedAssets,
    itemsWithBareUrls,
  };

  return {
    metrics,
    maxItemId,
    maxItemTitle,
  };
}

function collectDomMetrics(element: HTMLElement | null) {
  if (!element) return {};
  return {
    domNodes: element.querySelectorAll('*').length,
    tables: element.querySelectorAll('table').length,
    rows: element.querySelectorAll('tr').length,
    cells: element.querySelectorAll('td, th').length,
    images: element.querySelectorAll('img').length,
    links: element.querySelectorAll('a').length,
    textChars: element.textContent?.length || 0,
    htmlChars: element.innerHTML.length,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  };
}

function logRenderDebug(trace: RenderDebugTrace | null | undefined, event: string, payload: Record<string, unknown> = {}) {
  if (!trace || trace.finished) return;
  const entry = {
    traceId: trace.id,
    kind: trace.kind,
    event,
    elapsedMs: roundMs(nowMs() - trace.startedAt),
    documentId: trace.documentId,
    itemId: trace.itemId,
    ...payload,
  };
  if (typeof window !== 'undefined') {
    window.__knowledgeRenderDebugLogs = window.__knowledgeRenderDebugLogs || [];
    window.__knowledgeRenderDebugLogs.push(entry);
  }
  console.info('[knowledge-render-debug]', entry);
}

function startLongTaskObserver(trace: RenderDebugTrace) {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => {
        const task = {
          startMs: roundMs(entry.startTime - trace.startedAt),
          durationMs: roundMs(entry.duration),
          name: entry.name || 'longtask',
        };
        trace.longTasks.push(task);
        logRenderDebug(trace, 'longtask', task);
      });
    });
    observer.observe({ entryTypes: ['longtask'] });
    trace.longTaskObserver = observer;
  } catch (error) {
    logRenderDebug(trace, 'longtask:observer-unavailable', { message: error instanceof Error ? error.message : String(error) });
  }
}

function createRenderDebugTrace(kind: RenderDebugKind, document: KnowledgeDocument, content: string, item?: KnowledgeItem) {
  const trace: RenderDebugTrace = {
    id: `${kind}-${Date.now()}-${++renderDebugSeq}`,
    kind,
    startedAt: nowMs(),
    documentId: document.id,
    documentName: document.file_name,
    itemId: item?.id,
    itemTitle: item?.title,
    contentLength: String(content || '').length,
    contentMetrics: collectContentMetrics(content),
    longTasks: [],
  };
  startLongTaskObserver(trace);
  logRenderDebug(trace, 'trace:start', {
    documentName: trace.documentName,
    itemTitle: trace.itemTitle,
    contentLength: trace.contentLength,
    metrics: trace.contentMetrics,
  });
  console.table([{ traceId: trace.id, ...trace.contentMetrics }]);
  return trace;
}

function updateTraceContentMetrics(trace: RenderDebugTrace | null | undefined, content: string) {
  if (!trace || trace.finished) return;
  const metrics = collectContentMetrics(content);
  trace.contentLength = String(content || '').length;
  trace.contentMetrics = metrics;
  logRenderDebug(trace, 'content:metrics', {
    contentLength: trace.contentLength,
    metrics,
  });
}

function updateTraceItemsMetrics(trace: RenderDebugTrace | null | undefined, items: KnowledgeItem[]) {
  if (!trace || trace.finished) return;
  const { metrics, maxItemId, maxItemTitle } = collectItemsContentMetrics(items);
  trace.contentLength = metrics.chars;
  trace.contentMetrics = metrics;
  logRenderDebug(trace, 'items:metrics', {
    itemCount: items.length,
    contentLength: trace.contentLength,
    metrics,
    maxItemId,
    maxItemTitle,
  });
}

function finishRenderDebugTrace(trace: RenderDebugTrace | null | undefined, reason: string, payload: Record<string, unknown> = {}) {
  if (!trace || trace.finished) return;
  logRenderDebug(trace, 'trace:finish', {
    reason,
    totalMs: roundMs(nowMs() - trace.startedAt),
    longTaskCount: trace.longTasks.length,
    ...payload,
  });
  if (trace.longTasks.length) {
    console.table(trace.longTasks.map((task) => ({ traceId: trace.id, ...task })));
  }
  trace.longTaskObserver?.disconnect();
  trace.finished = true;
}

function logProfilerRender(
  trace: RenderDebugTrace | null | undefined,
  profilerId: string,
  phase: string,
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number
) {
  logRenderDebug(trace, 'react-profiler', {
    profilerId,
    phase,
    actualDurationMs: roundMs(actualDuration),
    baseDurationMs: roundMs(baseDuration),
    profilerStartMs: roundMs(startTime - (trace?.startedAt || 0)),
    profilerCommitMs: roundMs(commitTime - (trace?.startedAt || 0)),
  });
}

type KnowledgeViewer = {
  document: KnowledgeDocument;
  mode: 'analysis' | 'items' | 'markdown';
  targetItemId?: string;
};

function KnowledgeBasePage() {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [index, setIndex] = useState<KnowledgeBaseIndex>(emptyIndex);
  const [activeFolderId, setActiveFolderId] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [migrationRunning, setMigrationRunning] = useState(false);
  const [migrationDialogOpen, setMigrationDialogOpen] = useState(false);
  const [pendingMigrationStatus, setPendingMigrationStatus] = useState<KnowledgeBaseMigrationStatus | null>(null);
  const [viewer, setViewer] = useState<KnowledgeViewer | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);
  const [viewerTrace, setViewerTrace] = useState<RenderDebugTrace | null>(null);
  const [markdownPreview, setMarkdownPreview] = useState('');
  const [itemsPreview, setItemsPreview] = useState<KnowledgeItem[]>([]);
  const [analysisSnapshot, setAnalysisSnapshot] = useState<KnowledgeAnalysisSnapshot | null>(null);
  const [batchSize, setBatchSize] = useState(20);
  const [startingMatching, setStartingMatching] = useState(false);
  const [developerMode, setDeveloperMode] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [submittedSearchKeyword, setSubmittedSearchKeyword] = useState('');
  const [searchPage, setSearchPage] = useState<KnowledgeBaseSearchPage | null>(null);
  const [searchError, setSearchError] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameFolderTarget, setRenameFolderTarget] = useState<{ id: string; name: string } | null>(null);
  const [retryingDocumentIds, setRetryingDocumentIds] = useState<Set<string>>(() => new Set());
  const [visibleDocumentCount, setVisibleDocumentCount] = useState(documentRenderBatchSize);
  const [dragPayload, setDragPayload] = useState<KnowledgeDragPayload | null>(null);
  const [folderDropTargetId, setFolderDropTargetId] = useState<string | null>(null);
  const [documentDropTarget, setDocumentDropTarget] = useState<KnowledgeDocumentDropTarget | null>(null);
  const [dragSaving, setDragSaving] = useState(false);
  const autoMatchingIdsRef = useRef(new Set<string>());
  const documentParseNoticeIdsRef = useRef(new Set<string>());
  const viewerRequestIdRef = useRef(0);
  const viewerTraceRef = useRef<RenderDebugTrace | null>(null);
  const searchRequestIdRef = useRef(0);
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();

  const activeFolder = index.folders.find((folder) => folder.id === activeFolderId) || index.folders[0];
  const documentsByFolder = useMemo(() => {
    const grouped = new Map<string, KnowledgeDocument[]>();
    index.documents.forEach((document) => {
      const folderDocuments = grouped.get(document.folder_id);
      if (folderDocuments) {
        folderDocuments.push(document);
        return;
      }
      grouped.set(document.folder_id, [document]);
    });
    return grouped;
  }, [index.documents]);
  const documents = activeFolder ? documentsByFolder.get(activeFolder.id) || emptyDocuments : emptyDocuments;
  const visibleDocuments = documents.slice(0, Math.min(visibleDocumentCount, documents.length));

  useEffect(() => {
    void loadInitialData();
    window.addEventListener('focus', loadDeveloperMode);
    document.addEventListener('visibilitychange', loadDeveloperMode);
    const unsubscribe = window.yibiao?.knowledgeBase.onEvent(({ document }) => {
      const parseMessage = document.error || document.message;
      if (document.status === 'error'
        && isLibreOfficeRequiredMessage(parseMessage)
        && !documentParseNoticeIdsRef.current.has(document.id)) {
        documentParseNoticeIdsRef.current.add(document.id);
        showDocumentParseNotice(parseMessage);
      }
      setIndex((prev) => ({
        ...prev,
        documents: prev.documents.some((item) => item.id === document.id)
          ? prev.documents.map((item) => (item.id === document.id ? document : item))
          : [...prev.documents, document],
      }));
      setViewer((prev) => (prev?.document.id === document.id ? { ...prev, document } : prev));
      setAnalysisSnapshot((prev) => (prev?.document.id === document.id ? { ...prev, document } : prev));
    });
    return () => {
      window.removeEventListener('focus', loadDeveloperMode);
      document.removeEventListener('visibilitychange', loadDeveloperMode);
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    setVisibleDocumentCount(documentRenderBatchSize);
  }, [activeFolder?.id, documents.length]);

  useEffect(() => {
    if (visibleDocumentCount >= documents.length) return undefined;
    const timeoutId = window.setTimeout(() => {
      startTransition(() => {
        setVisibleDocumentCount((count) => Math.min(count + documentRenderBatchSize, documents.length));
      });
    }, 24);
    return () => window.clearTimeout(timeoutId);
  }, [documents.length, visibleDocumentCount]);

  useEffect(() => {
    if (developerMode) return;
    const pendingDocuments = index.documents.filter((document) => document.status === 'ready_for_matching' && !autoMatchingIdsRef.current.has(document.id));
    pendingDocuments.forEach((document) => {
      autoMatchingIdsRef.current.add(document.id);
      void startMatching(document, 20, { silent: true });
    });
  }, [developerMode, index.documents]);

  useEffect(() => {
    if (!developerMode && viewer?.mode === 'analysis') {
      viewerRequestIdRef.current += 1;
      setViewer(null);
      setViewerLoading(false);
      setAnalysisSnapshot(null);
    }
  }, [developerMode, viewer?.mode]);

  useEffect(() => {
    if ((!activeFolderId || !index.folders.some((folder) => folder.id === activeFolderId)) && index.folders[0]) {
      setActiveFolderId(index.folders[0].id);
    }
  }, [activeFolderId, index.folders]);

  useEffect(() => {
    if (viewer?.mode === 'analysis') {
      void loadAnalysis(viewer.document.id, { silent: true });
    }
  }, [viewer?.document.id, viewer?.document.status, viewer?.mode]);

  const loadInitialData = async () => {
    try {
      setListLoading(true);
      const config = await window.yibiao?.config.load();
      setDeveloperMode(Boolean(config?.developer_mode));
      const migrationStatus = await window.yibiao?.knowledgeBase.getMigrationStatus();
      let data: KnowledgeBaseIndex | undefined;
      if (migrationStatus?.needsMigration) {
        setPendingMigrationStatus(migrationStatus);
        setMigrationDialogOpen(true);
        data = await window.yibiao?.knowledgeBase.list();
      } else {
        data = await window.yibiao?.knowledgeBase.list();
        if (migrationStatus?.cleanupPending) {
          showToast(migrationStatus.message || '旧知识库 JSON 清理未完成，将在下次进入时继续处理', 'info');
        }
      }
      if (data) {
        setIndex(data);
        setActiveFolderId((currentId) => (
          data.folders.some((folder) => folder.id === currentId) ? currentId : data.folders[0]?.id || ''
        ));
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取知识库失败', 'error');
    } finally {
      setLoading(false);
      setListLoading(false);
    }
  };

  const applyKnowledgeIndex = (data: KnowledgeBaseIndex) => {
    setIndex(data);
    setActiveFolderId((currentId) => (
      data.folders.some((folder) => folder.id === currentId) ? currentId : data.folders[0]?.id || ''
    ));
  };

  const clearDragState = () => {
    setDragPayload(null);
    setFolderDropTargetId(null);
    setDocumentDropTarget(null);
  };

  const getDropPosition = (event: DragEvent<HTMLElement>): KnowledgeDropPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const startFolderDrag = (event: DragEvent<HTMLElement>, folderId: string) => {
    if (migrationRunning || dragSaving) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `folder:${folderId}`);
    setDragPayload({ kind: 'folder', folderId });
  };

  const startDocumentDrag = (event: DragEvent<HTMLElement>, document: KnowledgeDocument) => {
    if (migrationRunning || dragSaving || !canMoveKnowledgeDocument(document)) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `document:${document.id}`);
    setDragPayload({ kind: 'document', documentId: document.id, folderId: document.folder_id });
  };

  const handleFolderDragOver = (event: DragEvent<HTMLElement>, folderId: string) => {
    if (!dragPayload || migrationRunning || dragSaving) return;
    if (dragPayload.kind === 'folder' && dragPayload.folderId === folderId) return;
    if (dragPayload.kind === 'document' && dragPayload.folderId === folderId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setFolderDropTargetId(folderId);
    setDocumentDropTarget(null);
  };

  const handleFolderDrop = async (event: DragEvent<HTMLElement>, folderId: string) => {
    if (!dragPayload || migrationRunning || dragSaving) return;
    event.preventDefault();
    const payload = dragPayload;
    const position = getDropPosition(event);
    setDragSaving(true);
    try {
      const result = payload.kind === 'folder'
        ? await window.yibiao?.knowledgeBase.reorderFolder(payload.folderId, folderId, position)
        : await window.yibiao?.knowledgeBase.moveDocument(payload.documentId, folderId, null, 'after');
      if (!result?.success || !result.index) {
        throw new Error(result?.message || '拖拽操作失败');
      }
      applyKnowledgeIndex(result.index);
      showToast(result.message, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '拖拽操作失败', 'error');
    } finally {
      setDragSaving(false);
      clearDragState();
    }
  };

  const handleDocumentDragOver = (event: DragEvent<HTMLElement>, document: KnowledgeDocument) => {
    if (!dragPayload || dragPayload.kind !== 'document' || migrationRunning || dragSaving || dragPayload.documentId === document.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setFolderDropTargetId(null);
    setDocumentDropTarget({ documentId: document.id, position: getDropPosition(event) });
  };

  const handleDocumentDrop = async (event: DragEvent<HTMLElement>, document: KnowledgeDocument) => {
    if (!dragPayload || dragPayload.kind !== 'document' || migrationRunning || dragSaving || dragPayload.documentId === document.id) return;
    event.preventDefault();
    const position = getDropPosition(event);
    setDragSaving(true);
    try {
      const result = await window.yibiao?.knowledgeBase.moveDocument(dragPayload.documentId, document.folder_id, document.id, position);
      if (!result?.success || !result.index) {
        throw new Error(result?.message || '文档排序失败');
      }
      applyKnowledgeIndex(result.index);
      setActiveFolderId(document.folder_id);
      showToast(result.message, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '文档排序失败', 'error');
    } finally {
      setDragSaving(false);
      clearDragState();
    }
  };

  const cancelMigration = () => {
    if (migrationRunning) return;
    setMigrationDialogOpen(false);
    setPendingMigrationStatus(null);
    showToast('已暂缓知识库迁移，下次进入知识库会继续提示', 'info');
  };

  const confirmMigration = async () => {
    if (migrationRunning) return;
    setMigrationRunning(true);
    setLoading(true);
    try {
      const result = await window.yibiao?.knowledgeBase.migrateLegacy();
      if (!result?.success) {
        throw new Error(result?.message || '知识库迁移失败');
      }
      const data = result.index || await window.yibiao?.knowledgeBase.list();
      if (!data) {
        throw new Error('知识库迁移完成，但读取迁移结果失败');
      }
      applyKnowledgeIndex(data);
      setPendingMigrationStatus(null);
      setMigrationDialogOpen(false);
      showToast(result.message || '知识库迁移完成', result.cleanupPending ? 'info' : 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '知识库迁移失败', 'error');
    } finally {
      setMigrationRunning(false);
      setLoading(false);
    }
  };

  const loadDeveloperMode = async () => {
    try {
      const config = await window.yibiao?.config.load();
      setDeveloperMode(Boolean(config?.developer_mode));
    } catch (error) {
      console.warn('读取开发者模式失败', error);
      setDeveloperMode(false);
    }
  };

  const loadAnalysis = async (documentId: string, options?: { silent?: boolean }) => {
    try {
      const data = await window.yibiao?.knowledgeBase.readAnalysis(documentId);
      if (data) setAnalysisSnapshot(data);
    } catch (error) {
      if (!options?.silent) {
        showToast(error instanceof Error ? error.message : '读取分析结果失败', 'error');
      }
    }
  };

  const createFolder = async () => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    const name = newFolderName.trim();
    if (!name) {
      showToast('请输入文件夹名称', 'info');
      return;
    }

    try {
      setCreatingFolder(true);
      const folder = await window.yibiao?.knowledgeBase.createFolder(name.trim());
      if (!folder) return;
      setIndex((prev) => ({ ...prev, folders: [...prev.folders, folder] }));
      setActiveFolderId(folder.id);
      setNewFolderName('');
      setShowCreateFolder(false);
      showToast('文件夹已创建', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '创建文件夹失败', 'error');
    } finally {
      setCreatingFolder(false);
    }
  };

  const uploadDocuments = async () => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    if (!activeFolder) {
      showToast('请先创建文件夹', 'info');
      return;
    }

    try {
      setLoading(true);
      const result = await window.yibiao?.knowledgeBase.uploadDocuments(activeFolder.id);
      if (!result?.success) {
        const message = result?.message || '未选择文档';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, 'info');
        return;
      }
      if (result.documents?.length) {
        setIndex((prev) => ({ ...prev, documents: mergeDocuments(prev.documents, result.documents || []) }));
      }
      showToast(result.message, 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '上传文档失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const openRenameFolderDialog = (folderId: string, folderName: string) => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    setRenameFolderTarget({ id: folderId, name: folderName });
  };

  const confirmRenameFolder = async (name: string) => {
    const target = renameFolderTarget;
    if (!target) return;
    const folder = await window.yibiao?.knowledgeBase.renameFolder(target.id, name);
    if (!folder) throw new Error('重命名文件夹失败');
    setIndex((prev) => ({
      ...prev,
      folders: prev.folders.map((item) => (item.id === folder.id ? folder : item)),
    }));
    showToast('文件夹已重命名', 'success');
  };

  const deleteFolder = async (folderId: string, folderName: string) => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    const count = documentsByFolder.get(folderId)?.length || 0;
    if (!(await confirm({
      title: '删除文件夹',
      description: `确定删除文件夹“${folderName}”吗？其中 ${count} 个文档也会一起删除。`,
      confirmText: '删除',
      danger: true,
    }))) return;

    try {
      const result = await window.yibiao?.knowledgeBase.deleteFolder(folderId);
      const folders = index.folders.filter((item) => item.id !== folderId);
      const documents = index.documents.filter((document) => document.folder_id !== folderId);
      setIndex({ folders, documents });
      if (activeFolderId === folderId) {
        setActiveFolderId(folders[0]?.id || '');
      }
      setViewer((prev) => (prev?.document.folder_id === folderId ? null : prev));
      showToast(result?.message || '文件夹已删除', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除文件夹失败', 'error');
    }
  };

  const deleteDocument = async (document: KnowledgeDocument) => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    if (!(await confirm({
      title: '删除文档',
      description: `确定删除文档“${document.file_name}”吗？`,
      confirmText: '删除',
      danger: true,
    }))) return;

    try {
      const result = await window.yibiao?.knowledgeBase.deleteDocument(document.id);
      setIndex((prev) => ({ ...prev, documents: prev.documents.filter((item) => item.id !== document.id) }));
      setViewer((prev) => (prev?.document.id === document.id ? null : prev));
      showToast(result?.message || '文档已删除', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除文档失败', 'error');
    }
  };

  const retryDocument = async (document: KnowledgeDocument) => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }

    setRetryingDocumentIds((prev) => new Set(prev).add(document.id));
    try {
      const result = await window.yibiao?.knowledgeBase.retryDocument(document.id);
      if (result?.document) {
        const updatedDocument = result.document;
        setIndex((prev) => ({ ...prev, documents: mergeDocuments(prev.documents, [updatedDocument]) }));
        setViewer((prev) => (prev?.document.id === updatedDocument.id ? { ...prev, document: updatedDocument } : prev));
        setAnalysisSnapshot((prev) => (prev?.document.id === updatedDocument.id ? { ...prev, document: updatedDocument } : prev));
      }
      if (!result?.success) {
        const message = result?.message || '重试失败';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, 'info');
        return;
      }
      showToast(result.message || '已重新开始解析', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '重试失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setRetryingDocumentIds((prev) => {
        const next = new Set(prev);
        next.delete(document.id);
        return next;
      });
    }
  };

  const finishActiveViewerTrace = (reason: string, payload: Record<string, unknown> = {}) => {
    finishRenderDebugTrace(viewerTraceRef.current, reason, payload);
    viewerTraceRef.current = null;
    setViewerTrace(null);
  };

  const createViewerTrace = (document: KnowledgeDocument, mode: KnowledgeViewer['mode'], requestId: number) => {
    finishActiveViewerTrace('viewer-trace-replaced', { nextMode: mode, requestId });
    if (!developerMode || mode === 'analysis') {
      return null;
    }

    const kind: RenderDebugKind = mode === 'markdown' ? 'document-markdown' : 'document-items';
    const trace = createRenderDebugTrace(kind, document, '');
    viewerTraceRef.current = trace;
    setViewerTrace(trace);
    logRenderDebug(trace, 'click:open-document', {
      mode,
      requestId,
      status: document.status,
      itemCount: document.item_count || 0,
      blockCount: document.block_count || 0,
      filteredBlockCount: document.filtered_block_count || 0,
      candidateItemCount: document.candidate_item_count || 0,
    });
    return trace;
  };

  const openDocument = async (document: KnowledgeDocument, mode: KnowledgeViewer['mode'], targetItemId?: string) => {
    if (migrationRunning) {
      showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    if (mode === 'analysis' && !developerMode) {
      return;
    }
    const requestId = viewerRequestIdRef.current + 1;
    viewerRequestIdRef.current = requestId;
    const trace = createViewerTrace(document, mode, requestId);
    setViewerLoading(mode !== 'analysis');
    logRenderDebug(trace, 'state:loading-start', { loading: mode !== 'analysis' });
    startTransition(() => {
      setViewer({ document, mode, targetItemId });
      setMarkdownPreview('');
      setItemsPreview([]);
      if (mode === 'analysis') {
        setAnalysisSnapshot(null);
      }
    });
    logRenderDebug(trace, 'state:viewer-transition-scheduled', { mode });
    if (mode === 'analysis') {
      await loadAnalysis(document.id);
      return;
    }

    try {
      if (mode === 'markdown') {
        const readStartedAt = nowMs();
        logRenderDebug(trace, 'ipc:read:start', { api: 'knowledgeBase.readMarkdown', requestId });
        const markdown = await window.yibiao?.knowledgeBase.readMarkdown(document.id);
        const content = markdown || '';
        logRenderDebug(trace, 'ipc:read:end', {
          api: 'knowledgeBase.readMarkdown',
          requestId,
          readMs: roundMs(nowMs() - readStartedAt),
          contentLength: content.length,
        });
        if (viewerRequestIdRef.current !== requestId) {
          finishRenderDebugTrace(trace, 'stale-read-result', { requestId, latestRequestId: viewerRequestIdRef.current });
          return;
        }
        updateTraceContentMetrics(trace, content);
        if (viewerRequestIdRef.current === requestId) {
          logRenderDebug(trace, 'state:set-markdown-preview', { contentLength: content.length });
          setMarkdownPreview(content);
        }
      } else {
        const readStartedAt = nowMs();
        logRenderDebug(trace, 'ipc:read:start', { api: 'knowledgeBase.readItems', requestId });
        const items = await window.yibiao?.knowledgeBase.readItems(document.id);
        const nextItems = items || [];
        logRenderDebug(trace, 'ipc:read:end', {
          api: 'knowledgeBase.readItems',
          requestId,
          readMs: roundMs(nowMs() - readStartedAt),
          itemCount: nextItems.length,
        });
        if (viewerRequestIdRef.current !== requestId) {
          finishRenderDebugTrace(trace, 'stale-read-result', { requestId, latestRequestId: viewerRequestIdRef.current });
          return;
        }
        updateTraceItemsMetrics(trace, nextItems);
        if (targetItemId && !nextItems.some((item) => item.id === targetItemId)) {
          showToast('对应知识条目已不存在，请重新检索', 'info');
          closeViewer();
          return;
        }
        if (viewerRequestIdRef.current === requestId) {
          logRenderDebug(trace, 'state:set-items-preview', { itemCount: nextItems.length });
          setItemsPreview(nextItems);
        }
      }
    } catch (error) {
      if (viewerRequestIdRef.current === requestId) {
        logRenderDebug(trace, 'ipc:read:error', { message: error instanceof Error ? error.message : String(error) });
        finishRenderDebugTrace(trace, 'read-error');
        showToast(error instanceof Error ? error.message : '读取文档结果失败', 'error');
      }
    } finally {
      if (viewerRequestIdRef.current === requestId) {
        setViewerLoading(false);
        logRenderDebug(trace, 'state:loading-false');
      }
    }
  };

  const fetchGlobalSearch = async (keyword: string, page: number) => {
    const requestId = ++searchRequestIdRef.current;
    setSearchError('');
    setSearchLoading(true);
    try {
      const result = await window.yibiao?.knowledgeBase.search({ keyword, page });
      if (searchRequestIdRef.current !== requestId) return;
      if (result) setSearchPage(result);
    } catch (error) {
      if (searchRequestIdRef.current === requestId) {
        const message = error instanceof Error ? error.message : '知识库检索失败';
        setSearchError(message);
        showToast(message, 'error');
      }
    } finally {
      if (searchRequestIdRef.current === requestId) setSearchLoading(false);
    }
  };

  const clearGlobalSearch = () => {
    searchRequestIdRef.current += 1;
    setSearchKeyword('');
    setSubmittedSearchKeyword('');
    setSearchPage(null);
    setSearchError('');
    setSearchLoading(false);
  };

  const runGlobalSearch = async () => {
    const keyword = searchKeyword.trim();
    if (!keyword) {
      clearGlobalSearch();
      return;
    }
    setSubmittedSearchKeyword(keyword);
    setSearchPage(null);
    await fetchGlobalSearch(keyword, 1);
  };

  const openSearchResult = async (result: KnowledgeBaseSearchResult) => {
    const document = index.documents.find((item) => item.id === result.document_id);
    if (!document) {
      showToast('对应知识文档已不存在，请重新检索', 'info');
      return;
    }
    setActiveFolderId(result.folder_id);
    await openDocument(document, 'items', result.item_id);
  };

  const closeViewer = () => {
    viewerRequestIdRef.current += 1;
    finishActiveViewerTrace('viewer-closed');
    startTransition(() => {
      setViewer(null);
      setViewerLoading(false);
      setViewerTrace(null);
      setItemsPreview([]);
      setMarkdownPreview('');
      setAnalysisSnapshot(null);
    });
  };

  const startMatching = async (targetDocument = viewer?.document, batchSizeOverride = batchSize, options?: { silent?: boolean }) => {
    if (migrationRunning) {
      if (!options?.silent) showToast('知识库迁移中，请稍候', 'info');
      return;
    }
    if (!targetDocument) return;
    try {
      setStartingMatching(true);
      const result = await window.yibiao?.knowledgeBase.startMatching(targetDocument.id, batchSizeOverride);
      if (!options?.silent) {
        showToast(result?.message || '已提交匹配任务', result?.success ? 'success' : 'info');
      }
      if (developerMode) {
        await loadAnalysis(targetDocument.id, { silent: true });
      }
    } catch (error) {
      if (!options?.silent) {
        showToast(error instanceof Error ? error.message : '启动段落匹配失败', 'error');
      }
    } finally {
      setStartingMatching(false);
    }
  };

  const migrationDialog = pendingMigrationStatus ? (
    <KnowledgeMigrationDialog
      open={migrationDialogOpen}
      status={pendingMigrationStatus}
      running={migrationRunning}
      onCancel={cancelMigration}
      onConfirm={() => void confirmMigration()}
    />
  ) : null;

  if (viewer) {
    return (
      <>
        <KnowledgeDocumentViewer
          document={viewer.document}
          mode={viewer.mode}
          targetItemId={viewer.targetItemId}
          itemsPreview={itemsPreview}
          markdownPreview={markdownPreview}
          analysisSnapshot={analysisSnapshot}
          viewerLoading={viewerLoading}
          viewerTrace={viewerTrace}
          batchSize={batchSize}
          startingMatching={startingMatching}
          developerMode={developerMode}
          onBatchSizeChange={setBatchSize}
          onBack={closeViewer}
          onModeChange={(mode) => void openDocument(viewer.document, mode)}
          onStartMatching={() => void startMatching()}
          onRefreshAnalysis={() => void loadAnalysis(viewer.document.id)}
        />
        {migrationDialog}
      </>
    );
  }

  return (
    <>
      <div className={pageShell}>
        <PageHeader
          title="知识库"
          subtitle={`${index.folders.length} 个文件夹 / ${index.documents.length} 个文档 · 当前：${activeFolder?.name || '未选择文件夹'}`}
          actions={(
            <>
              <Button variant="outline" onClick={() => setShowCreateFolder((value) => !value)} disabled={migrationRunning || listLoading}>新建文件夹</Button>
              <Button onClick={uploadDocuments} loading={loading || migrationRunning} disabled={!activeFolder}>
                <Upload className="h-4 w-4" />
                上传文档
              </Button>
            </>
          )}
        />

        <div className={toolbarBar}>
          <form className="flex min-w-[260px] flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); void runGlobalSearch(); }}>
            <Input
              className="max-w-md"
              value={searchKeyword}
              onChange={(event) => setSearchKeyword(event.target.value)}
              placeholder="检索全部知识"
              aria-label="全库检索"
            />
            <Button type="submit" variant="secondary" disabled={searchLoading || !searchKeyword.trim()}>
              <Search className="h-3.5 w-3.5" />
              {searchLoading ? '检索中...' : '检索'}
            </Button>
            {submittedSearchKeyword && (
              <Button variant="ghost" onClick={clearGlobalSearch}>
                <ArrowLeft className="h-3.5 w-3.5" />
                返回文件夹
              </Button>
            )}
          </form>
          <span className="text-xs tabular-nums text-ink-muted">共 {index.documents.length} 个文档</span>
        </div>

        {submittedSearchKeyword ? (
          <KnowledgeSearchResults
            keyword={submittedSearchKeyword}
            resultPage={searchPage}
            error={searchError}
            onPageChange={(page) => { void fetchGlobalSearch(submittedSearchKeyword, page); }}
            loading={searchLoading}
            onOpenResult={(result) => { void openSearchResult(result); }}
          />
        ) : (
          <>
            {showCreateFolder && (
              <form
                className={`${toolbarBar} gap-2`}
                onSubmit={(event) => { event.preventDefault(); void createFolder(); }}
              >
                <Input autoFocus className="max-w-xs" value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} placeholder="输入文件夹名称" disabled={migrationRunning} />
                <Button type="submit" loading={creatingFolder} disabled={migrationRunning}>创建</Button>
                <Button variant="outline" onClick={() => { setNewFolderName(''); setShowCreateFolder(false); }}>取消</Button>
              </form>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
              <aside className={`${panelCard} flex flex-col`}>
                <div className="flex items-center justify-between border-b border-line px-4 py-3">
                  <strong className="text-sm font-semibold text-ink">文件夹</strong>
                  <span className="text-xs tabular-nums text-ink-muted">{index.folders.length} 个</span>
                </div>
                {listLoading ? (
                  <div className="px-4 py-8 text-center text-[13px] text-ink-muted">正在读取知识库...</div>
                ) : index.folders.length ? (
                  <div className="flex flex-col gap-1 p-2">
                    {index.folders.map((folder) => {
                      const count = documentsByFolder.get(folder.id)?.length || 0;
                      const dragging = dragPayload?.kind === 'folder' && dragPayload.folderId === folder.id;
                      const dropTarget = folderDropTargetId === folder.id;
                      const active = folder.id === activeFolder?.id;
                      return (
                        <article
                          key={folder.id}
                          className={`rounded-md border px-2 py-2 transition-colors ${active ? 'border-brand/30 bg-brand-subtle' : 'border-transparent hover:bg-surface-subtle'} ${dragging ? 'opacity-50' : ''} ${dropTarget ? 'border-brand border-dashed' : ''}`}
                          onDragOver={(event) => handleFolderDragOver(event, folder.id)}
                          onDrop={(event) => { void handleFolderDrop(event, folder.id); }}
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className="cursor-grab text-ink-muted"
                              draggable={!migrationRunning && !dragSaving}
                              onDragStart={(event) => startFolderDrag(event, folder.id)}
                              onDragEnd={clearDragState}
                              title="拖拽排序"
                              aria-hidden="true"
                            ><GripVertical className="h-3.5 w-3.5" /></span>
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => startTransition(() => setActiveFolderId(folder.id))} disabled={migrationRunning}>
                              <Folder className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                              <span className="min-w-0 flex-1">
                                <strong className={`block truncate text-[13px] ${active ? 'text-brand' : 'text-ink'}`}>{folder.name}</strong>
                                <small className="block text-xs tabular-nums text-ink-muted">
                                  {dropTarget && dragPayload?.kind === 'document' ? '松开移动到此文件夹' : `${count} 个文档`}
                                </small>
                              </span>
                            </button>
                          </div>
                          <div className="mt-1 flex items-center gap-3 pl-6">
                            <button type="button" className={textAction} onClick={() => openRenameFolderDialog(folder.id, folder.name)} disabled={migrationRunning}>重命名</button>
                            <button type="button" className={textActionDanger} onClick={() => void deleteFolder(folder.id, folder.name)} disabled={migrationRunning}>删除</button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-4 py-8 text-center text-[13px] text-ink-secondary">
                    <strong className="block text-sm text-ink">还没有文件夹</strong>
                    <span className="mt-1 block">先创建一个文件夹，再上传历史资料。</span>
                  </div>
                )}
              </aside>

              <main className={panelCard}>
                <div className="flex items-center justify-between border-b border-line px-4 py-3">
                  <strong className="text-sm font-semibold text-ink">{activeFolder?.name || '未选择文件夹'}</strong>
                  <span className="text-xs tabular-nums text-ink-muted">{documents.length} 个文档</span>
                </div>

                {listLoading ? (
                  <div className="px-4 py-12 text-center text-[13px] text-ink-muted">正在读取知识库...</div>
                ) : documents.length ? (
                  <div className="divide-y divide-line">
                    {visibleDocuments.map((document) => {
                      const retrying = retryingDocumentIds.has(document.id);
                      const canDragDocument = canMoveKnowledgeDocument(document) && !migrationRunning && !dragSaving;
                      const dragging = dragPayload?.kind === 'document' && dragPayload.documentId === document.id;
                      const dropAt = documentDropTarget?.documentId === document.id ? documentDropTarget.position : null;
                      return (
                        <article
                          key={document.id}
                          className={`flex flex-col gap-2.5 px-4 py-3.5 transition-colors hover:bg-surface-subtle/60 ${dragging ? 'opacity-50' : ''} ${dropAt ? 'border-t-2 border-t-brand' : ''}`}
                          onDragOver={(event) => handleDocumentDragOver(event, document)}
                          onDrop={(event) => { void handleDocumentDrop(event, document); }}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-start gap-2">
                              <span
                                className="mt-0.5 cursor-grab text-ink-muted"
                                draggable={canDragDocument}
                                onDragStart={(event) => startDocumentDrag(event, document)}
                                onDragEnd={clearDragState}
                                title={canDragDocument ? '拖拽排序或移动到文件夹' : '处理中，暂不可拖动'}
                                aria-hidden="true"
                              ><GripVertical className="h-3.5 w-3.5" /></span>
                              <div className="min-w-0">
                                <strong className="block truncate text-sm font-semibold text-ink" title={document.file_name}>{document.file_name}</strong>
                                {developerMode && <code className="text-[11px] text-ink-muted">文档ID：{document.id}</code>}
                              </div>
                            </div>
                            <Badge
                              tone={document.status === 'success' ? 'success' : document.status === 'error' ? 'danger' : ['pending', 'copying', 'converting', 'extracting'].includes(document.status) ? 'neutral' : 'info'}
                            >
                              {statusLabels[document.status]}
                            </Badge>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle" aria-label={`处理进度 ${document.progress}%`}>
                            <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${Math.max(0, Math.min(100, document.progress || 0))}%` }} />
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-ink-secondary">
                            <span className="min-w-0 flex-1 truncate" title={document.message}>{document.message}</span>
                            <span>{document.item_count || 0} 条知识</span>
                            <span>{document.candidate_item_count || 0} 个候选</span>
                            <span>{document.block_count || 0} 个 block</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-4 border-t border-line pt-2">
                            {developerMode && <button type="button" className={textAction} onClick={() => void openDocument(document, 'analysis')} disabled={migrationRunning || !canOpenAnalysis(document)}>分析调试</button>}
                            <button type="button" className={textAction} onClick={() => void openDocument(document, 'items')} disabled={migrationRunning || document.status !== 'success'}>查看条目</button>
                            <button type="button" className={textAction} onClick={() => void openDocument(document, 'markdown')} disabled={migrationRunning || !canOpenMarkdown(document)}>查看 Markdown</button>
                            {document.status === 'error' && (
                              <button type="button" className={textAction} onClick={() => void retryDocument(document)} disabled={migrationRunning || retrying}>
                                {retrying ? '重试中...' : '重试'}
                              </button>
                            )}
                            <button type="button" className={textActionDanger} onClick={() => void deleteDocument(document)} disabled={migrationRunning}>删除</button>
                          </div>
                        </article>
                      );
                    })}
                    {visibleDocuments.length < documents.length && (
                      <div className="px-4 py-4 text-center text-xs tabular-nums text-ink-muted">
                        正在加载更多文档... 已显示 {visibleDocuments.length} / {documents.length} 个文档。
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="px-4 py-12 text-center text-[13px] text-ink-secondary">
                    <strong className="block text-sm text-ink">当前文件夹暂无文档</strong>
                    <span className="mt-1 block">支持上传 .doc、.docx、.wps、.pdf、.md、.xls、.xlsx 文档。</span>
                  </div>
                )}
              </main>
            </div>
          </>
        )}
      </div>
      {migrationDialog}
      {confirmDialog}
      <TextInputDialog
        open={Boolean(renameFolderTarget)}
        onOpenChange={(open) => { if (!open) setRenameFolderTarget(null); }}
        title="重命名文件夹"
        description="输入新的文件夹名称，保存后立即生效。"
        label="文件夹名称"
        initialValue={renameFolderTarget?.name || ''}
        confirmText="保存"
        onConfirm={confirmRenameFolder}
      />
    </>
  );
}

interface KnowledgeMigrationDialogProps {
  open: boolean;
  status: KnowledgeBaseMigrationStatus;
  running: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function KnowledgeEmptyBox({
  title,
  description,
  large,
  spinner,
  bare,
  descriptionRole,
}: {
  title: ReactNode;
  description: ReactNode;
  large?: boolean;
  spinner?: boolean;
  bare?: boolean;
  descriptionRole?: 'alert';
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-1.5 rounded-lg text-center text-[13px] text-ink-secondary ${
        large ? 'px-6 py-12' : 'px-5 py-7'
      } ${bare ? 'border-0 bg-transparent' : 'border border-dashed border-line bg-surface-subtle'}`}
    >
      {spinner ? (
        <span className="inline-block h-[15px] w-[15px] animate-spin rounded-full border-2 border-brand-subtle border-t-brand" aria-hidden="true" />
      ) : null}
      <strong className="text-sm font-semibold text-ink">{title}</strong>
      <p className="m-0 text-xs" role={descriptionRole}>{description}</p>
    </div>
  );
}

function KnowledgeMigrationDialog({ open, status, running, onCancel, onConfirm }: KnowledgeMigrationDialogProps) {
  const { total, completed, skipped } = getMigrationCounts(status);

  return (
    <DialogContent
      open={open}
      onOpenChange={(nextOpen) => { if (!nextOpen) onCancel(); }}
      title="知识库数据迁移"
      description="知识库已升级为本地数据库管理，读写更高效，大量知识库也不卡"
      footer={(
        <>
          <Button variant="outline" onClick={onCancel} disabled={running}>暂不迁移</Button>
          <Button onClick={onConfirm} disabled={running} loading={running}>
            {running ? '迁移中...' : '开始迁移'}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <section className={`rounded-md border px-3.5 py-3${skipped ? ' border-[var(--status-warning)] bg-[var(--status-warning-bg)]' : ' border-line bg-surface-subtle'}`}>
          <strong className="text-[13px] text-ink">迁移规则</strong>
          <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">
            本次只迁移状态为“已完成”的文档；未完成或处理中的文档会被丢弃，不会迁移到新版本知识库。
          </p>
        </section>
        <section className="rounded-md border border-line bg-surface-subtle px-3.5 py-3">
          <strong className="text-[13px] text-ink">进行中文档处理方式</strong>
          <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">
            如果旧版知识库里还有未处理完成的文档，请先重新安装v2.4版本，将所有知识库文档解析为“已完成”状态后，再更新至v2.5以上版本执行迁移。
          </p>
        </section>

        <div className="grid grid-cols-3 gap-2.5" aria-label="旧知识库迁移统计">
          <div className="flex flex-col gap-1 rounded-md border border-line bg-surface px-3 py-2.5">
            <span className="text-xs text-ink-secondary">旧文档总数</span>
            <strong className="text-xl font-semibold tabular-nums text-ink">{total}</strong>
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-line bg-surface px-3 py-2.5">
            <span className="text-xs text-ink-secondary">可迁移：已完成</span>
            <strong className="text-xl font-semibold tabular-nums text-ink">{completed}</strong>
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-line bg-surface px-3 py-2.5">
            <span className="text-xs text-ink-secondary">将跳过：未完成/处理中</span>
            <strong className={`text-xl font-semibold tabular-nums ${skipped ? 'text-[var(--status-warning)]' : 'text-ink'}`}>{skipped}</strong>
          </div>
        </div>
      </div>
    </DialogContent>
  );
}

interface KnowledgeDocumentViewerProps {
  document: KnowledgeDocument;
  mode: KnowledgeViewer['mode'];
  targetItemId?: string;
  itemsPreview: KnowledgeItem[];
  markdownPreview: string;
  analysisSnapshot: KnowledgeAnalysisSnapshot | null;
  viewerLoading: boolean;
  viewerTrace: RenderDebugTrace | null;
  batchSize: number;
  startingMatching: boolean;
  developerMode: boolean;
  onBatchSizeChange: (value: number) => void;
  onBack: () => void;
  onModeChange: (mode: KnowledgeViewer['mode']) => void;
  onStartMatching: () => void;
  onRefreshAnalysis: () => void;
}

function KnowledgeDocumentViewer({
  document,
  mode,
  targetItemId,
  itemsPreview,
  markdownPreview,
  analysisSnapshot,
  viewerLoading,
  viewerTrace,
  batchSize,
  startingMatching,
  developerMode,
  onBatchSizeChange,
  onBack,
  onModeChange,
  onStartMatching,
  onRefreshAnalysis,
}: KnowledgeDocumentViewerProps) {
  const { showToast } = useToast();
  const [sourceItem, setSourceItem] = useState<KnowledgeItem | null>(null);
  const [sourceRendering, setSourceRendering] = useState(false);
  const [sourceTrace, setSourceTrace] = useState<RenderDebugTrace | null>(null);
  const renderRequestIdRef = useRef(0);
  const sourceTraceRef = useRef<RenderDebugTrace | null>(null);
  const pendingTargetItemIdRef = useRef(targetItemId);

  useEffect(() => {
    finishRenderDebugTrace(sourceTraceRef.current, 'viewer-reset');
    sourceTraceRef.current = null;
    setSourceItem(null);
    setSourceRendering(false);
    setSourceTrace(null);
    renderRequestIdRef.current += 1;
    pendingTargetItemIdRef.current = targetItemId;
  }, [document.id, mode, targetItemId]);

  const openSourceItem = (item: KnowledgeItem) => {
    renderRequestIdRef.current += 1;
    const requestId = renderRequestIdRef.current;
    finishRenderDebugTrace(sourceTraceRef.current, 'source-trace-replaced');
    const trace = developerMode ? createRenderDebugTrace('item-source', document, item.content || '', item) : null;
    sourceTraceRef.current = trace;

    setSourceItem(item);
    setSourceRendering(true);
    setSourceTrace(trace);
    logRenderDebug(trace, 'click:open-source');
    window.requestAnimationFrame(() => {
      if (renderRequestIdRef.current === requestId) {
        logRenderDebug(trace, 'raf:release-markdown-render');
        setSourceRendering(false);
      }
    });
  };

  // 全局检索点击定位只消费一次：条目加载完成后自动打开对应原文，关闭后不再自动弹出。
  useEffect(() => {
    if (mode !== 'items' || viewerLoading || !pendingTargetItemIdRef.current) return;
    const item = itemsPreview.find((entry) => entry.id === pendingTargetItemIdRef.current);
    if (!item) return;
    pendingTargetItemIdRef.current = undefined;
    openSourceItem(item);
  }, [itemsPreview, mode, targetItemId, viewerLoading]);

  const closeSourceItem = () => {
    renderRequestIdRef.current += 1;
    finishRenderDebugTrace(sourceTraceRef.current, 'source-view-closed');
    sourceTraceRef.current = null;
    setSourceItem(null);
    setSourceRendering(false);
    setSourceTrace(null);
  };

  const copyDebugLogs = async () => {
    const logs = window.__knowledgeRenderDebugLogs || [];
    if (!logs.length) {
      showToast('暂无渲染调试日志', 'info');
      return;
    }

    try {
      await navigator.clipboard.writeText(JSON.stringify(logs, null, 2));
      showToast(`渲染调试日志已复制（${logs.length} 条）`, 'success');
    } catch (error) {
      console.warn('复制渲染调试日志失败', error);
      showToast('复制调试日志失败', 'error');
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-4 text-ink">
      <section className={toolbarBar}>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary">
          <span>知识库</span>
          <strong className="font-semibold text-ink">{document.file_name}</strong>
          {developerMode && <code className="inline-block font-mono text-[11px] text-ink-muted">文档ID：{document.id}</code>}
          <small className="text-xs tabular-nums text-ink-muted">{mode === 'analysis' ? '分析调试' : mode === 'items' ? `${document.item_count || 0} 条知识` : 'Markdown 原文'}</small>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onBack}>返回知识库</Button>
          {developerMode && <Button variant="outline" size="sm" onClick={() => void copyDebugLogs()}>复制调试日志</Button>}
          {developerMode && (
            <Button
              variant="outline"
              size="sm"
              aria-pressed={mode === 'analysis'}
              className={mode === 'analysis' ? 'border-brand/30 bg-brand-subtle text-brand' : undefined}
              onClick={() => onModeChange('analysis')}
            >
              分析调试
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            aria-pressed={mode === 'items'}
            className={mode === 'items' ? 'border-brand/30 bg-brand-subtle text-brand' : undefined}
            onClick={() => onModeChange('items')}
            disabled={document.status !== 'success'}
          >
            知识条目
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-pressed={mode === 'markdown'}
            className={mode === 'markdown' ? 'border-brand/30 bg-brand-subtle text-brand' : undefined}
            onClick={() => onModeChange('markdown')}
            disabled={!canOpenMarkdown(document)}
          >
            Markdown
          </Button>
        </div>
      </section>

      <section className="flex min-h-0 flex-col gap-3.5 text-ink">
        {mode === 'analysis' && developerMode ? (
          <KnowledgeAnalysisView
            document={document}
            snapshot={analysisSnapshot}
            batchSize={batchSize}
            startingMatching={startingMatching}
            onBatchSizeChange={onBatchSizeChange}
            onStartMatching={onStartMatching}
            onRefresh={onRefreshAnalysis}
          />
        ) : mode === 'items' ? (
          viewerLoading ? (
            <KnowledgeEmptyBox title="正在读取知识条目..." description="条目较多时需要稍等片刻。" />
          ) : (
            <DebuggableMarkdownContent
              className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3"
              debugTrace={mode === 'items' ? viewerTrace : null}
              developerMode={developerMode}
              profilerId="knowledge-items-list"
            >
              {itemsPreview.length ? itemsPreview.map((item) => (
                <KnowledgeItemCard
                  key={item.id}
                  item={item}
                  developerMode={developerMode}
                  onOpenSource={() => openSourceItem(item)}
                />
              )) : <KnowledgeEmptyBox title="暂无知识条目" description="文档完成整理后会显示结果。" />}
            </DebuggableMarkdownContent>
          )
        ) : (
          <MarkdownFullscreenViewer
            className="markdown-viewer"
            title={`${document.file_name}全屏查看`}
            fullscreenChildren={viewerLoading ? (
              <KnowledgeEmptyBox large title="正在读取 Markdown..." description="原文内容较大时需要稍等片刻。" />
            ) : (
              <MarkdownRenderer>{markdownPreview || '暂无 Markdown 内容'}</MarkdownRenderer>
            )}
          >
            {viewerLoading ? (
              <KnowledgeEmptyBox large title="正在读取 Markdown..." description="原文内容较大时需要稍等片刻。" />
            ) : (
              <DebuggableMarkdownContent
                className=""
                debugTrace={mode === 'markdown' ? viewerTrace : null}
                developerMode={developerMode}
                profilerId="knowledge-document-markdown"
              >
                <MarkdownRenderer>{markdownPreview || '暂无 Markdown 内容'}</MarkdownRenderer>
              </DebuggableMarkdownContent>
            )}
          </MarkdownFullscreenViewer>
        )}
      </section>

      {sourceItem && (
        <KnowledgeItemSourceDialog
          open
          item={sourceItem}
          developerMode={developerMode}
          rendering={sourceRendering}
          debugTrace={sourceTrace}
          onClose={closeSourceItem}
        />
      )}
    </div>
  );
}

interface KnowledgeItemCardProps {
  item: KnowledgeItem;
  developerMode: boolean;
  onOpenSource: () => void;
}

function KnowledgeItemCard({ item, developerMode, onOpenSource }: KnowledgeItemCardProps) {
  return (
    <article className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink">
      {developerMode && <code className="inline-block font-mono text-[11px] text-ink-muted">条目ID：{item.id}</code>}
      <strong className="text-sm font-semibold text-ink">{item.title}</strong>
      <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">{item.resume}</p>
      <button type="button" className={`${textAction} self-start`} onClick={onOpenSource}>查看原文</button>
    </article>
  );
}

interface KnowledgeItemSourceViewerProps {
  open: boolean;
  item: KnowledgeItem;
  developerMode: boolean;
  rendering: boolean;
  debugTrace: RenderDebugTrace | null;
  onClose: () => void;
}

function KnowledgeItemSourceDialog({ open, item, developerMode, rendering, debugTrace, onClose }: KnowledgeItemSourceViewerProps) {
  useLayoutEffect(() => {
    if (!developerMode || !debugTrace || !rendering) return;
    logRenderDebug(debugTrace, 'loading:commit');
  }, [debugTrace, developerMode, rendering]);

  useEffect(() => {
    if (!developerMode || !debugTrace || !rendering) return undefined;
    const frameId = window.requestAnimationFrame(() => {
      logRenderDebug(debugTrace, 'loading:next-frame-visible');
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [debugTrace, developerMode, rendering]);

  return (
    <DialogContent
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={item.title}
      description="查看该知识条目对应的原始 Markdown 片段。"
      size="lg"
      className="max-w-[860px]"
      footer={<Button variant="outline" onClick={onClose}>关闭</Button>}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-ink-secondary">知识条目原文</span>
        {developerMode && <code className="inline-block font-mono text-[11px] text-ink-muted">条目ID：{item.id}</code>}
      </div>
      {rendering ? (
        <KnowledgeEmptyBox bare large spinner title="正在渲染原文..." description="内容较大时需要稍等片刻。" />
      ) : (
        <MarkdownFullscreenViewer
          className="markdown-viewer min-h-[240px] max-h-[60vh] overflow-y-auto"
          title={`${item.title}原文全屏查看`}
          fullscreenChildren={(
            <MarkdownRenderer enableGfm={false} linkMode="text" linkTextClassName="text-brand" imageMode="lazy">
              {item.content || '暂无原文内容'}
            </MarkdownRenderer>
          )}
        >
          <DebuggableMarkdownContent
            className=""
            debugTrace={debugTrace}
            developerMode={developerMode}
            profilerId="knowledge-item-source"
          >
            <MarkdownRenderer enableGfm={false} linkMode="text" linkTextClassName="text-brand" imageMode="lazy">
              {item.content || '暂无原文内容'}
            </MarkdownRenderer>
          </DebuggableMarkdownContent>
        </MarkdownFullscreenViewer>
      )}
    </DialogContent>
  );
}

interface DebuggableMarkdownContentProps {
  children: ReactNode;
  className: string;
  debugTrace: RenderDebugTrace | null;
  developerMode: boolean;
  profilerId: string;
}

function DebuggableMarkdownContent({ children, className, debugTrace, developerMode, profilerId }: DebuggableMarkdownContentProps) {
  const contentRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!developerMode || !debugTrace) return;
    logRenderDebug(debugTrace, 'dom:commit', collectDomMetrics(contentRef.current));
  });

  useEffect(() => {
    if (!developerMode || !debugTrace) return undefined;
    const frameId = window.requestAnimationFrame(() => {
      logRenderDebug(debugTrace, 'dom:next-frame-visible', collectDomMetrics(contentRef.current));
      finishRenderDebugTrace(debugTrace, 'next-frame-visible');
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [debugTrace, developerMode]);

  const content = <div ref={contentRef} className={className}>{children}</div>;
  if (!developerMode || !debugTrace) return content;

  return (
    <Profiler
      id={profilerId}
      onRender={(id, phase, actualDuration, baseDuration, startTime, commitTime) => {
        logProfilerRender(debugTrace, id, phase, actualDuration, baseDuration, startTime, commitTime);
      }}
    >
      {content}
    </Profiler>
  );
}

interface KnowledgeAnalysisViewProps {
  document: KnowledgeDocument;
  snapshot: KnowledgeAnalysisSnapshot | null;
  batchSize: number;
  startingMatching: boolean;
  onBatchSizeChange: (value: number) => void;
  onStartMatching: () => void;
  onRefresh: () => void;
}

function KnowledgeAnalysisView({ document, snapshot, batchSize, startingMatching, onBatchSizeChange, onStartMatching, onRefresh }: KnowledgeAnalysisViewProps) {
  const report = snapshot?.report;
  const canStart = ['ready_for_matching', 'success', 'error'].includes(document.status) && Boolean(snapshot?.candidate_items.length);

  return (
    <div className="flex min-h-0 flex-col gap-3.5 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3.5">
        <div>
          <strong>分批段落匹配</strong>
          <p className="mt-1 text-xs text-ink-secondary">
            候选条目已由 AI 两轮抽取生成。这里设置每批投入多少条知识条目，程序会用稳定全文前缀循环匹配段落并执行补漏。
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-ink-secondary">
          <span>每批条目数</span>
          <Input
            className="h-8 w-20 px-2 tabular-nums"
            type="number"
            min={1}
            max={100}
            value={batchSize}
            onChange={(event) => onBatchSizeChange(Number(event.target.value) || 1)}
          />
        </label>
        <Button onClick={onStartMatching} disabled={!canStart || startingMatching}>
          {startingMatching ? '提交中...' : document.status === 'success' ? '重新匹配' : '开始匹配'}
        </Button>
        <Button variant="outline" onClick={onRefresh}>刷新</Button>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2.5">
        <StatCard label="有效 block" value={snapshot?.block_count ?? document.block_count ?? 0} />
        <StatCard label="筛除 block" value={snapshot?.filtered_blocks_count ?? document.filtered_block_count ?? 0} />
        <StatCard label="候选条目" value={snapshot?.candidate_items.length ?? document.candidate_item_count ?? 0} />
        <StatCard label="最终条目" value={report?.final_items_count ?? document.item_count ?? 0} />
        <StatCard label="覆盖率" value={report ? `${Math.round(report.coverage_rate * 100)}%` : '-'} />
        <StatCard label="补漏新增" value={report?.new_items_from_recovery_count ?? 0} />
        <StatCard label="Markdown 字符" value={formatInteger(snapshot?.markdown_chars)} />
        <StatCard label="保留 block 字符" value={formatInteger(snapshot?.kept_block_chars)} />
        <StatCard label="条目覆盖字符" value={formatInteger(snapshot?.covered_unique_content_chars)} />
        <StatCard label="原文真实覆盖率" value={formatPercent(snapshot?.coverage_rate_vs_markdown)} />
      </div>

      {report && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-subtle px-3.5 py-2.5 text-xs tabular-nums text-ink-secondary">
          <strong>处理报告</strong>
          <span>已匹配 {report.matched_blocks_count} 个 block</span>
          <span>AI 舍弃 {report.discarded_blocks_count} 个 block</span>
          <span>重试后系统舍弃 {report.system_discarded_after_retry_count} 个 block</span>
          <span>补漏轮次 {report.recovery_attempt_count}</span>
          <span>批次大小 {report.batch_size}</span>
        </div>
      )}

      {snapshot?.debug_log_path && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-subtle px-3.5 py-2.5 text-xs tabular-nums text-ink-secondary">
          <strong>开发者日志</strong>
          <code className="font-mono text-[11px] text-ink-muted">{snapshot.debug_log_path}</code>
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-3.5">
        <section className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
            <strong>候选知识条目</strong>
            <span>{snapshot?.candidate_items.length || 0} 条</span>
          </div>
          <div className="flex flex-col gap-2">
            {snapshot?.candidate_items.length ? snapshot.candidate_items.map((item) => (
              <article className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink" key={item.id}>
                <small className="text-[11px] tabular-nums text-ink-muted">{item.id}</small>
                <strong className="text-sm font-semibold text-ink">{item.title}</strong>
                <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">{item.summary}</p>
              </article>
            )) : <KnowledgeEmptyBox title="暂无候选条目" description="上传处理完成后会显示 AI 提取出的知识条目。" />}
          </div>
        </section>

        <section className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
            <strong>舍弃记录</strong>
            <span>{(snapshot?.discarded.length || 0) + (snapshot?.system_discarded_after_retry.length || 0)} 组</span>
          </div>
          <div className="flex flex-col gap-2">
            {snapshot && (snapshot.discarded.length || snapshot.system_discarded_after_retry.length) ? (
              [...snapshot.discarded, ...snapshot.system_discarded_after_retry].map((item, index) => (
                <article className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink" key={`${item.reason}-${index}`}>
                  <small className="text-[11px] tabular-nums text-ink-muted">{item.block_ids.length} 个 block</small>
                  <strong className="text-sm font-semibold text-ink">{item.reason}</strong>
                  <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">{item.block_ids.join('、')}</p>
                </article>
              ))
            ) : <KnowledgeEmptyBox title="暂无舍弃记录" description="完成段落匹配和补漏后会显示。" />}
          </div>
        </section>
      </div>
    </div>
  );
}

function formatInteger(value?: number) {
  return typeof value === 'number' ? value.toLocaleString('zh-CN') : '-';
}

function formatPercent(value?: number) {
  return typeof value === 'number' ? `${Math.round(value * 100)}%` : '-';
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink">
      <span className="text-xs text-ink-secondary">{label}</span>
      <strong className="text-xl font-semibold tabular-nums text-ink">{value}</strong>
    </div>
  );
}

function canOpenAnalysis(document: KnowledgeDocument) {
  return !['pending', 'copying', 'converting', 'extracting'].includes(document.status);
}

function canOpenMarkdown(document: KnowledgeDocument) {
  return !['pending', 'copying'].includes(document.status);
}

function canMoveKnowledgeDocument(document: KnowledgeDocument) {
  return ['ready_for_matching', 'success', 'error'].includes(document.status);
}

function getMigrationCounts(status: KnowledgeBaseMigrationStatus) {
  const total = Math.max(0, Number(status.legacyDocumentCount || 0));
  const skipped = Math.max(0, Number(status.legacySkippedDocumentCount || 0));
  const completed = Math.max(0, Number(status.legacyCompletedDocumentCount ?? Math.max(0, total - skipped)));
  return { total, completed, skipped };
}

function mergeDocuments(prev: KnowledgeDocument[], next: KnowledgeDocument[]) {
  const byId = new Map(prev.map((document) => [document.id, document]));
  next.forEach((document) => byId.set(document.id, document));
  return Array.from(byId.values());
}

interface KnowledgeSearchResultsProps {
  keyword: string;
  resultPage: KnowledgeBaseSearchPage | null;
  error: string;
  loading: boolean;
  onPageChange: (page: number) => void;
  onOpenResult: (result: KnowledgeBaseSearchResult) => void;
}

function KnowledgeSearchResults({ keyword, resultPage, error, loading, onPageChange, onOpenResult }: KnowledgeSearchResultsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [resultPage]);
  const results = resultPage?.items || [];
  const totalPages = resultPage ? Math.max(1, Math.ceil(resultPage.total / resultPage.pageSize)) : 1;

  return (
    <section className="flex min-h-0 flex-col gap-3.5 text-ink" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <strong>“{keyword}”的检索结果</strong>
        <span aria-live="polite">
          {loading ? '正在检索' : resultPage ? `共 ${resultPage.total} 条知识` : '检索失败'}
        </span>
      </div>
      {resultPage ? (
        <div className="flex max-h-[68vh] flex-col gap-2.5 overflow-y-auto" ref={listRef}>
          {error && <p role="alert">检索失败，仍显示上次成功的结果。请重新检索或翻页。{error}</p>}
          {results.length ? results.map((result) => (
            <article className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink" key={`${result.document_id}:${result.item_id}`}>
              <div className="flex gap-1.5 text-xs text-ink-muted">
                <span>{result.folder_name}</span>
                <span aria-hidden="true">/</span>
                <strong className="text-ink-secondary">{result.file_name}</strong>
              </div>
              <h3 className="text-sm font-semibold text-ink">{result.title}</h3>
              <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">{result.snippet || result.resume || '该条目暂无可显示片段'}</p>
              <button type="button" className={`${textAction} self-start`} onClick={() => onOpenResult(result)}>
                打开知识条目
              </button>
            </article>
          )) : (
            <KnowledgeEmptyBox large title="没有找到相关知识" description="请更换关键字，或确认相关文档已经完成知识整理。" />
          )}
        </div>
      ) : loading ? (
        <KnowledgeEmptyBox large title="正在检索全部知识库..." description="检索完成后会显示对应文档和知识片段。" />
      ) : (
        <KnowledgeEmptyBox large title="知识库检索失败" description={`${error} 请点击“检索”重试。`} descriptionRole="alert" />
      )}
      {resultPage && resultPage.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line pt-2.5 text-xs tabular-nums text-ink-secondary">
          <span>
            第 {resultPage.page} / {totalPages} 页 · 当前显示 {(resultPage.page - 1) * resultPage.pageSize + 1}–{(resultPage.page - 1) * resultPage.pageSize + results.length} 条
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={loading || resultPage.page <= 1}
              onClick={() => onPageChange(resultPage.page - 1)}
            >
              上一页
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={loading || resultPage.page >= totalPages}
              onClick={() => onPageChange(resultPage.page + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

export default KnowledgeBasePage;
