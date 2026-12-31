import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useAuth } from '../../../shared/api/auth';
import { sseManager } from '../../../shared/api/sse';
import { useToast } from '../../../shared/ui';
import { AlertBanner, Badge, Button, Card, PageHeader } from '../../../shared/ui/primitives';
import type { BadgeProps } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import { dualLayerPdfApi, dualLayerPdfError } from '../api';
import type {
  DualLayerPdfEnvironment,
  DualLayerPdfItem,
  DualLayerPdfItemStatus,
  DualLayerPdfState,
  DualLayerPdfTaskState,
} from '../types';

const STATUS_LABELS: Record<DualLayerPdfItemStatus, string> = {
  pending: '等待转换',
  converting: '准备中',
  rendering: '生成页面',
  ocr: '识别图片文字',
  done: '已完成',
  error: '转换失败',
  canceled: '已取消',
};

const ACTIVE_STATUSES: DualLayerPdfItemStatus[] = ['converting', 'rendering', 'ocr'];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false });
}

function itemProgress(item: DualLayerPdfItem): number {
  if (item.status === 'done') return 100;
  if (ACTIVE_STATUSES.includes(item.status)) {
    return item.pageCount > 0 ? Math.max(5, Math.round((item.pageDone / item.pageCount) * 100)) : 5;
  }
  return 0;
}

function describeItem(item: DualLayerPdfItem): string {
  switch (item.status) {
    case 'converting':
      return item.backendLabel ? `正在用 ${item.backendLabel} 转换 Word` : '正在读取 PDF 内容';
    case 'rendering':
      return item.pageCount ? `正在生成页面 ${item.pageDone}/${item.pageCount}` : '正在生成页面';
    case 'ocr':
      return item.pageCount ? `正在识别图片文字 ${item.pageDone}/${item.pageCount}` : '正在识别图片文字';
    case 'done':
      return `已完成，共 ${item.pageCount} 页${item.ocrImagePages ? `，其中 ${item.ocrImagePages} 页含图片` : ''}`;
    case 'error':
      return item.message || '转换失败';
    case 'canceled':
      return '已取消，可重试';
    default:
      return '等待转换';
  }
}

function taskStatusLabel(task: DualLayerPdfTaskState): string {
  switch (task.status) {
    case 'running':
      return '运行中';
    case 'success':
      return '已完成';
    case 'error':
      return '有失败';
    default:
      return '已取消';
  }
}

function itemStatusTone(status: DualLayerPdfItemStatus): BadgeProps['tone'] {
  switch (status) {
    case 'done':
      return 'success';
    case 'error':
      return 'danger';
    case 'canceled':
      return 'warning';
    case 'converting':
    case 'rendering':
    case 'ocr':
      return 'brand';
    default:
      return 'neutral';
  }
}

function taskStatusTone(status: DualLayerPdfTaskState['status']): BadgeProps['tone'] {
  switch (status) {
    case 'success':
      return 'success';
    case 'error':
      return 'danger';
    case 'running':
      return 'brand';
    default:
      return 'warning';
  }
}

function EnvBadge({ ok, children }: { ok: boolean; children: string }) {
  return <Badge tone={ok ? 'success' : 'danger'}>{children}</Badge>;
}

function ProgressBar({ value, active = false, label }: { value: number; active?: boolean; label: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      className="relative h-[7px] overflow-hidden rounded-full bg-brand-subtle"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
    >
      <span
        className={cn(
          'block h-full rounded-full bg-brand transition-[width] duration-200',
          active && 'animate-pulse motion-reduce:animate-none',
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

function TaskPanel({ task }: { task: DualLayerPdfTaskState }) {
  const logs = task.logs.slice(-8);
  return (
    <Card
      className={cn(
        'grid gap-2.5 px-[22px] py-[18px]',
        task.status === 'success' && 'border-[var(--status-success)]/30',
        task.status === 'error' && 'border-[var(--status-danger)]/30',
      )}
      aria-live="polite"
      aria-label="任务进度"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <span className="text-xs font-bold uppercase tracking-[0.08em] text-brand">任务进度</span>
          <strong className="text-sm">{task.message || taskStatusLabel(task)}</strong>
        </div>
        <div className="flex items-center gap-2.5">
          <Badge tone={taskStatusTone(task.status)}>{taskStatusLabel(task)}</Badge>
          <span className="text-xs tabular-nums text-ink-secondary">{task.progress}%</span>
        </div>
      </div>
      <ProgressBar value={task.progress} active={task.status === 'running'} label="转换任务进度" />
      <div className="text-[11.5px] text-ink-muted">
        开始于 {formatClock(task.startedAt)} · 更新于 {formatClock(task.updatedAt)}
      </div>
      {logs.length ? (
        <ul className="m-0 grid max-h-[150px] list-none gap-1 overflow-auto rounded-lg bg-surface-subtle px-3.5 py-2.5 text-xs leading-[1.6] text-ink-secondary">
          {logs.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ul>
      ) : null}
    </Card>
  );
}

function DualLayerPdfPage() {
  const { activeProjectId } = useProject();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [state, setState] = useState<DualLayerPdfState | null>(null);
  const [environment, setEnvironment] = useState<DualLayerPdfEnvironment | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [installingOcr, setInstallingOcr] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrInputRef = useRef<HTMLInputElement | null>(null);

  const reportError = useCallback((error: unknown, fallback: string) => {
    showToast(dualLayerPdfError(error, fallback), 'error');
  }, [showToast]);

  const loadAll = useCallback(async () => {
    if (activeProjectId == null) return;
    setLoadError('');
    try {
      const [nextState, nextEnvironment] = await Promise.all([dualLayerPdfApi.getState(), dualLayerPdfApi.getEnvironment()]);
      setState(nextState);
      setEnvironment(nextEnvironment);
    } catch (error) {
      const message = dualLayerPdfError(error, '读取转换状态失败');
      setLoadError(message);
      reportError(error, '读取转换状态失败');
    }
  }, [activeProjectId, reportError]);

  useEffect(() => {
    let disposed = false;
    setState(null);
    setEnvironment(null);
    if (activeProjectId == null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadAll().finally(() => { if (!disposed) setLoading(false); });
    const unsubscribe = sseManager.subscribe('dual-layer-pdf', (payload) => {
      if (disposed) return;
      const next = (payload as { state?: DualLayerPdfState } | null)?.state;
      if (next) setState(next);
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [activeProjectId, loadAll]);

  // SSE 断开时的兜底轮询：仅在任务运行期间每 2 秒拉一次状态。
  useEffect(() => {
    if (!state?.running || activeProjectId == null) return;
    const timer = window.setInterval(() => {
      void dualLayerPdfApi.getState().then(setState).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [state?.running, activeProjectId]);

  const runAction = useCallback(async (key: string, action: () => Promise<DualLayerPdfState | void>, fallback: string, doneMessage?: string) => {
    setBusyAction(key);
    try {
      const next = await action();
      if (next) setState(next);
      if (doneMessage) showToast(doneMessage, 'success');
    } catch (error) {
      reportError(error, fallback);
    } finally {
      setBusyAction('');
    }
  }, [reportError, showToast]);

  const uploadFileList = useCallback(async (fileList: File[]) => {
    if (!fileList.length) return;
    setUploading(true);
    try {
      const result = await dualLayerPdfApi.uploadFiles(fileList);
      const nextState = await dualLayerPdfApi.getState();
      setState(nextState);
      if (result.items.length) showToast(`已添加 ${result.items.length} 个文件`, 'success');
      if (result.errors.length) {
        showToast(result.errors.join('；').slice(0, 500), 'error');
      }
    } catch (error) {
      reportError(error, '上传文件失败');
    } finally {
      setUploading(false);
    }
  }, [reportError, showToast]);

  const onPickFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    void uploadFileList(files);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!activeProjectId || uploading || state?.running) return;
    void uploadFileList(Array.from(event.dataTransfer.files || []));
  };

  const onDropzoneKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!state?.running && !uploading) fileInputRef.current?.click();
    }
  };

  const onPickOcrPackage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setInstallingOcr(true);
    try {
      const nextEnvironment = await dualLayerPdfApi.uploadOcrPackage(file);
      setEnvironment(nextEnvironment);
      showToast('文字识别组件已安装', 'success');
    } catch (error) {
      reportError(error, '文字识别组件安装失败');
    } finally {
      setInstallingOcr(false);
    }
  };

  const items = state?.items || [];
  const pendingCount = items.filter((item) => item.status === 'pending').length;
  const doneCount = items.filter((item) => item.status === 'done').length;
  const running = Boolean(state?.running);
  const canceling = Boolean(state?.canceling);
  const isAdmin = user?.role === 'admin';
  const ocr = environment?.ocr;

  if (activeProjectId == null) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <div className="m-auto grid max-w-[620px] justify-items-center gap-2.5 p-10 text-center">
          <span className="text-xs font-bold uppercase tracking-[0.08em] text-brand">其他功能</span>
          <h2 className="m-0 text-[30px] tracking-[-0.03em] text-ink">双层 PDF 与离线 OCR</h2>
          <p className="m-0 leading-[1.75] text-ink-secondary">请先在左上角选择或创建一个项目，再上传 PDF / Word 文件。</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`${pageShell} h-full min-h-0 w-full overflow-hidden`}>
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto p-[18px] px-4 min-[720px]:px-8 min-[720px]:pb-[22px] min-[720px]:pt-7">
        <PageHeader
          title="双层 PDF 与离线 OCR"
          subtitle="把 PDF 或 Word（需服务端安装 LibreOffice）转换为可搜索的双层 PDF：页面图片上叠加位置对齐的不可见文字层，保留正文文字与书签；扫描件、图片中的文字由服务端 Chromium 加载离线 OCR 模型识别。"
        />

        {loadError ? (
          <AlertBanner
            tone="danger"
            action={
              <Button size="sm" variant="outline" onClick={() => { setLoading(true); void loadAll().finally(() => setLoading(false)); }}>
                重试
              </Button>
            }
          >
            加载失败：{loadError}
          </AlertBanner>
        ) : null}

        <Card className="grid gap-4 p-[18px] px-4 min-[720px]:px-6 min-[720px]:py-[22px]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-brand">01 · 选择文件</span>
              <h3 className="mb-0 mt-[5px] text-xl tracking-[-0.02em] text-ink">上传 PDF / Word</h3>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={uploading || running || loading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? '正在上传…' : '添加文件'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!items.length || running || uploading}
                onClick={() => void runAction('clear', () => dualLayerPdfApi.clear(), '清空列表失败', '列表已清空')}
              >
                清空列表
              </Button>
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".pdf,.docx,.doc,.wps,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            multiple
            onChange={onPickFiles}
          />
          <div
            className={cn(
              'grid cursor-pointer gap-2 rounded-lg border-[1.5px] border-dashed border-brand/35 bg-surface p-[26px] px-6 text-ink outline-none transition-[border-color,background-color,transform] duration-[140ms] hover:border-brand hover:bg-brand-subtle focus-visible:border-brand focus-visible:bg-brand-subtle',
              dragging && 'border-brand bg-brand-subtle -translate-y-px',
              running && 'cursor-not-allowed opacity-60',
            )}
            role="button"
            tabIndex={0}
            aria-disabled={running || uploading}
            onClick={() => { if (!running && !uploading) fileInputRef.current?.click(); }}
            onKeyDown={onDropzoneKeyDown}
            onDragOver={(event) => { event.preventDefault(); if (!running) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <strong className="text-[15px]">{uploading ? '正在上传并校验文件…' : '点击添加，或把 PDF / DOCX / DOC / WPS 拖到这里'}</strong>
            <span className="text-[12.5px] leading-[1.6] text-ink-secondary">可多份；单个文件不超过 100 MB。文件按项目工作区隔离保存，同名文件不会互相覆盖。</span>
            {items.length ? <small className="text-[12.5px] leading-[1.6] text-ink-secondary">已添加 {items.length} 份，{doneCount} 份已完成，{pendingCount} 份等待转换</small> : null}
          </div>
          {loading ? <div className="text-[12.5px] text-ink-muted">正在读取项目状态…</div> : null}
        </Card>

        <Card className="grid gap-4 p-[18px] px-4 min-[720px]:px-6 min-[720px]:py-[22px]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-brand">02 · 处理参数与运行环境</span>
              <h3 className="mb-0 mt-[5px] text-xl tracking-[-0.02em] text-ink">输出格式与文字层</h3>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink', running && 'cursor-not-allowed opacity-60')}>
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-brand"
                  checked={state?.pdfEnabled ?? true}
                  disabled={running || loading || !state || (state.pdfEnabled && !state.imageZipEnabled)}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    void runAction('options', () => dualLayerPdfApi.setOptions({ pdfEnabled: enabled }), '保存参数失败');
                  }}
                />
                <span>生成双层 PDF</span>
              </label>
              <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink', running && 'cursor-not-allowed opacity-60')}>
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-brand"
                  checked={state?.ocrEnabled ?? true}
                  disabled={running || loading || !state || !state.pdfEnabled}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    void runAction('options', () => dualLayerPdfApi.setOptions({ ocrEnabled: enabled }), '保存参数失败');
                  }}
                />
                <span>对图片/扫描页运行离线 OCR</span>
              </label>
              <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink', running && 'cursor-not-allowed opacity-60')}>
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-brand"
                  checked={state?.imageZipEnabled ?? false}
                  disabled={running || loading || !state}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    void runAction('options', () => dualLayerPdfApi.setOptions({ imageZipEnabled: enabled }), '保存参数失败');
                  }}
                />
                <span>生成逐页图片 ZIP</span>
              </label>
            </div>
          </div>
          <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary">
            双层 PDF 和逐页图片 ZIP 可分别生成或同时生成。离线 OCR 仅用于双层 PDF 的图片文字层。
          </p>
          <div className="grid grid-cols-1 gap-x-3.5 gap-y-2.5 min-[961px]:grid-cols-2">
            <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
              <div className="grid min-w-0 gap-1">
                <strong className="text-[13.5px]">PDF 页面渲染</strong>
                <small className="break-words text-xs leading-[1.55] text-ink-secondary" title={environment?.mutool.path || ''}>复用服务端打包的 mutool（150 dpi 输出页面图片）</small>
              </div>
              {!environment ? <Badge>检查中</Badge> : environment.mutool.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未找到 mutool</EnvBadge>}
            </div>
            <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
              <div className="grid min-w-0 gap-1">
                <strong className="text-[13.5px]">Word 转 PDF</strong>
                <small className="break-words text-xs leading-[1.55] text-ink-secondary">doc / docx / wps 依赖服务端 LibreOffice 无头转换</small>
              </div>
              {!environment ? <Badge>检查中</Badge> : environment.libreoffice.available
                ? <EnvBadge ok>可用（LibreOffice）</EnvBadge>
                : <EnvBadge ok={false}>未安装 LibreOffice</EnvBadge>}
            </div>
            <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
              <div className="grid min-w-0 gap-1">
                <strong className="text-[13.5px]">离线 OCR 引擎</strong>
                <small className="break-words text-xs leading-[1.55] text-ink-secondary">
                  {ocr?.available
                    ? `已安装 ${ocr.version ? `v${ocr.version}` : ''}${ocr.source === 'upload' ? '（管理员上传）' : '（YIBIAO_OCR_DIR）'}；模型：${ocr.models?.detection || '检测'} / ${ocr.models?.recognition || '识别'} / ${ocr.models?.orientation || '方向'}`
                    : ocr?.message || '未检测到文字识别组件'}
                </small>
              </div>
              {!environment ? <Badge>检查中</Badge> : ocr?.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未安装</EnvBadge>}
            </div>
            <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
              <div className="grid min-w-0 gap-1">
                <strong className="text-[13.5px]">Chromium 运行环境</strong>
                <small className="break-words text-xs leading-[1.55] text-ink-secondary">离线 OCR 在无头 Chromium 中加载 onnxruntime-web 与 ocr-v1 模型</small>
              </div>
              {!environment ? <Badge>检查中</Badge> : environment.chromium.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未找到 Chromium</EnvBadge>}
            </div>
          </div>
          {environment && (!environment.mutool.available || !environment.chromium.available) ? (
            <p className="m-0 rounded-lg bg-[var(--status-warning-bg)] px-3.5 py-2.5 text-[12.5px] leading-[1.65] text-[var(--status-warning)]" role="status">
              {!environment.mutool.available ? 'PDF 渲染工具 mutool 不可用，无法开始转换：请设置 YIBIAO_MUTOOL_PATH 或检查镜像打包。' : ''}
              {!environment.mutool.available && !environment.chromium.available ? ' ' : ''}
              {!environment.chromium.available ? '未找到 Chromium：OCR 不可用（仍可生成保留正文文字层的双层 PDF）。' : ''}
            </p>
          ) : null}
          {environment && !environment.libreoffice.available ? (
            <p className="m-0 rounded-lg bg-[var(--status-warning-bg)] px-3.5 py-2.5 text-[12.5px] leading-[1.65] text-[var(--status-warning)]" role="status">
              未安装 LibreOffice：可转换 PDF，Word 文件会失败。安装 LibreOffice 并设置 YIBIAO_LIBREOFFICE_PATH 后可支持 Word。
            </p>
          ) : null}
          {ocr && !ocr.available ? (
            <p className="m-0 rounded-lg bg-[var(--status-warning-bg)] px-3.5 py-2.5 text-[12.5px] leading-[1.65] text-[var(--status-warning)]" role="status">
              {ocr.message}
              {` 支持上传 ocr-v1 依赖包（zip，当前包上限 ${formatBytes(ocr.limits.packageBytes)}），或由运维把解压后的目录配置到 YIBIAO_OCR_DIR。`}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-3.5">
            <div className="grid max-w-[720px] gap-1">
              <strong className="text-[13.5px]">文字识别组件（ocr-v1）</strong>
              <small className="text-xs leading-[1.6] text-ink-secondary">
                包格式与桌面端一致：onnxruntime-web 运行库 + PP-OCRv5 检测/识别模型 + 方向分类模型 + 字典。
                模型不随仓库分发，上传后保存到服务器数据目录，对所有项目生效。
              </small>
            </div>
            {isAdmin ? (
              <>
                <input
                  ref={ocrInputRef}
                  type="file"
                  className="hidden"
                  accept=".zip,application/zip"
                  onChange={(event) => void onPickOcrPackage(event)}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={installingOcr || running || !ocr?.canUpload}
                  onClick={() => ocrInputRef.current?.click()}
                >
                  {installingOcr ? '正在校验并安装…' : ocr?.available ? '更新 OCR 组件（zip）' : '上传 OCR 组件（zip）'}
                </Button>
              </>
            ) : (
              <span className="text-xs text-ink-muted">仅管理员可以上传或更新文字识别组件</span>
            )}
          </div>
        </Card>

        {state?.task ? <TaskPanel task={state.task} /> : null}

        <Card className="grid content-start gap-4 p-[18px] px-4 min-[720px]:px-6 min-[720px]:py-[22px]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-brand">03 · 转换队列</span>
              <h3 className="mb-0 mt-[5px] text-xl tracking-[-0.02em] text-ink">文件与结果</h3>
            </div>
            <span className="text-[12.5px] text-ink-muted">{items.length ? `${items.length} 份文件` : '暂无文件'}</span>
          </div>
          {!items.length ? (
            <div className="rounded-lg border border-dashed border-line p-4 py-7 text-center text-[13px] text-ink-secondary">还没有上传文件。添加 PDF 或 Word 后，会在上方队列中显示进度与警告。</div>
          ) : (
            <ul className="m-0 grid list-none gap-2.5 p-0">
              {items.map((item) => {
                const active = ACTIVE_STATUSES.includes(item.status);
                const progress = itemProgress(item);
                const actionDisabled = running || Boolean(busyAction);
                return (
                  <li
                    key={item.id}
                    className={cn(
                      'flex flex-wrap items-start justify-between gap-[18px] rounded-lg border border-line bg-surface-subtle px-4 py-3.5',
                      item.status === 'done' && 'border-[var(--status-success)]/25',
                      item.status === 'error' && 'border-[var(--status-danger)]/30',
                    )}
                  >
                    <div className="grid min-w-[240px] flex-1 gap-[7px]">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <strong className="break-all text-sm" title={item.fileName}>{item.fileName}</strong>
                        <Badge tone={itemStatusTone(item.status)}>{STATUS_LABELS[item.status]}</Badge>
                        <small className="text-xs text-ink-muted">{formatBytes(item.size)}{item.backendLabel ? ` · ${item.backendLabel}` : ''}</small>
                      </div>
                      <div className="text-[12.5px] leading-[1.55] text-ink-secondary">{describeItem(item)}</div>
                      {active || item.status === 'done' ? (
                        <ProgressBar value={progress} active={active} label={`${item.fileName} 转换进度`} />
                      ) : null}
                      {item.status === 'ocr' && item.ocrFailedPages > 0 ? (
                        <div className="text-xs leading-[1.55] text-[var(--status-warning)]">已有 {item.ocrFailedPages} 页图片文字识别失败</div>
                      ) : null}
                      {item.warnings.map((warning) => (
                        <div key={warning} className="text-xs leading-[1.55] text-[var(--status-warning)]" role="status">{warning}</div>
                      ))}
                      {item.status === 'done' && item.outputName ? (
                        <div className="break-all text-xs text-ink-secondary" title={item.outputName}>
                          双层 PDF：{item.outputName}
                          {item.ocrImagePages > 0 ? `（含 ${item.ocrImagePages} 页图片${item.ocrFailedPages ? `，${item.ocrFailedPages} 页 OCR 失败` : '，已执行 OCR'}）` : ''}
                        </div>
                      ) : null}
                      {item.status === 'done' && item.imageZipName ? (
                        <div className="break-all text-xs text-ink-secondary" title={item.imageZipName}>
                          逐页图片 ZIP：{item.imageZipName}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {item.status === 'done' && item.outputName ? (
                        <Button
                          size="md"
                          disabled={busyAction === `download-${item.id}`}
                          onClick={() => void runAction(`download-${item.id}`, () => dualLayerPdfApi.download(item.id, item.outputName), '下载失败')}
                        >
                          下载 PDF
                        </Button>
                      ) : null}
                      {item.status === 'done' && item.imageZipName ? (
                        <Button
                          variant="secondary"
                          size="md"
                          disabled={busyAction === `download-images-${item.id}`}
                          onClick={() => void runAction(`download-images-${item.id}`, () => dualLayerPdfApi.downloadImages(item.id, item.imageZipName), '下载逐页图片失败')}
                        >
                          下载图片 ZIP
                        </Button>
                      ) : null}
                      {item.status === 'error' || item.status === 'canceled' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={actionDisabled}
                          onClick={() => void runAction(`retry-${item.id}`, () => dualLayerPdfApi.retry(item.id), '重试失败')}
                        >
                          重试
                        </Button>
                      ) : null}
                      {!active ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                          disabled={actionDisabled}
                          onClick={() => void runAction(`remove-${item.id}`, () => dualLayerPdfApi.remove(item.id), '移除失败')}
                        >
                          移除
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line bg-surface px-4 py-2.5 backdrop-blur-md min-[720px]:px-8 min-[720px]:py-3">
        <div className="text-[12.5px] text-ink-secondary">
          {state?.running
            ? `${canceling ? '正在取消…' : '任务运行中'} · 已完成 ${doneCount}/${items.length} 份 · 离开页面任务仍会继续`
            : pendingCount
              ? `${pendingCount} 份文件等待转换`
              : '所有文件已处理完成'}
        </div>
        <div className="flex items-center gap-3">
          {state?.running ? (
            <Button
              variant="danger"
              disabled={canceling || busyAction === 'cancel'}
              onClick={() => void runAction('cancel', () => dualLayerPdfApi.cancel(), '取消失败')}
            >
              {canceling ? '正在取消…' : '取消任务'}
            </Button>
          ) : (
            <Button
              disabled={!pendingCount || loading || busyAction === 'start' || (environment ? !environment.mutool.available : false)}
              title={environment && !environment.mutool.available ? 'PDF 渲染工具 mutool 不可用' : undefined}
              onClick={() => void runAction('start', () => dualLayerPdfApi.start(), '开始转换失败')}
            >
              {busyAction === 'start' ? '正在启动…' : '开始转换'}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

export default DualLayerPdfPage;
