import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useAuth } from '../../../shared/api/auth';
import { sseManager } from '../../../shared/api/sse';
import { useToast } from '../../../shared/ui';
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

function EnvBadge({ ok, children }: { ok: boolean; children: string }) {
  return <span className={`dual-layer-pdf-badge ${ok ? 'is-ok' : 'is-danger'}`}>{children}</span>;
}

function ProgressBar({ value, active = false, label }: { value: number; active?: boolean; label: string }) {
  return (
    <div
      className={`dual-layer-pdf-progress${active ? ' is-active' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
    >
      <span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

function TaskPanel({ task }: { task: DualLayerPdfTaskState }) {
  const logs = task.logs.slice(-8);
  return (
    <section className={`panel dual-layer-pdf-task is-${task.status}`} aria-live="polite" aria-label="任务进度">
      <div className="dual-layer-pdf-task-head">
        <div>
          <span className="dual-layer-pdf-kicker">任务进度</span>
          <strong>{task.message || taskStatusLabel(task)}</strong>
        </div>
        <div className="dual-layer-pdf-task-meta">
          <span className={`dual-layer-pdf-badge is-${task.status}`}>{taskStatusLabel(task)}</span>
          <span className="dual-layer-pdf-percent">{task.progress}%</span>
        </div>
      </div>
      <ProgressBar value={task.progress} active={task.status === 'running'} label="转换任务进度" />
      <div className="dual-layer-pdf-task-time">
        开始于 {formatClock(task.startedAt)} · 更新于 {formatClock(task.updatedAt)}
      </div>
      {logs.length ? (
        <ul className="dual-layer-pdf-task-logs">
          {logs.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ul>
      ) : null}
    </section>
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
      <div className="dual-layer-pdf-page">
        <div className="dual-layer-pdf-empty">
          <span className="dual-layer-pdf-kicker">其他功能</span>
          <h2>双层 PDF 与离线 OCR</h2>
          <p>请先在左上角选择或创建一个项目，再上传 PDF / Word 文件。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="dual-layer-pdf-page">
      <div className="dual-layer-pdf-scroll">
        <header className="dual-layer-pdf-hero">
          <span className="dual-layer-pdf-kicker">其他功能</span>
          <h2>双层 PDF 与离线 OCR</h2>
          <p>
            把 PDF 或 Word（需服务端安装 LibreOffice）转换为可搜索的双层 PDF：页面图片上叠加位置对齐的不可见文字层，
            保留正文文字与书签；扫描件、图片中的文字由服务端 Chromium 加载离线 OCR 模型识别。
          </p>
        </header>

        {loadError ? (
          <section className="panel dual-layer-pdf-alert is-danger" role="alert">
            <strong>加载失败</strong>
            <span>{loadError}</span>
            <button type="button" className="secondary-action" onClick={() => { setLoading(true); void loadAll().finally(() => setLoading(false)); }}>重试</button>
          </section>
        ) : null}

        <section className="panel dual-layer-pdf-card">
          <div className="dual-layer-pdf-card-head">
            <div>
              <span className="dual-layer-pdf-kicker">01 · 选择文件</span>
              <h3>上传 PDF / Word</h3>
            </div>
            <div className="dual-layer-pdf-head-actions">
              <button
                type="button"
                className="secondary-action"
                disabled={uploading || running || loading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? '正在上传…' : '添加文件'}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={!items.length || running || uploading}
                onClick={() => void runAction('clear', () => dualLayerPdfApi.clear(), '清空列表失败', '列表已清空')}
              >
                清空列表
              </button>
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            className="dual-layer-pdf-hidden-input"
            accept=".pdf,.docx,.doc,.wps,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            multiple
            onChange={onPickFiles}
          />
          <div
            className={`dual-layer-pdf-dropzone${dragging ? ' is-dragging' : ''}${running ? ' is-disabled' : ''}`}
            role="button"
            tabIndex={0}
            aria-disabled={running || uploading}
            onClick={() => { if (!running && !uploading) fileInputRef.current?.click(); }}
            onKeyDown={onDropzoneKeyDown}
            onDragOver={(event) => { event.preventDefault(); if (!running) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <strong>{uploading ? '正在上传并校验文件…' : '点击添加，或把 PDF / DOCX / DOC / WPS 拖到这里'}</strong>
            <span>可多份；单个文件不超过 100 MB。文件按项目工作区隔离保存，同名文件不会互相覆盖。</span>
            {items.length ? <small>已添加 {items.length} 份，{doneCount} 份已完成，{pendingCount} 份等待转换</small> : null}
          </div>
          {loading ? <div className="dual-layer-pdf-loading">正在读取项目状态…</div> : null}
        </section>

        <section className="panel dual-layer-pdf-card">
          <div className="dual-layer-pdf-card-head">
            <div>
              <span className="dual-layer-pdf-kicker">02 · 处理参数与运行环境</span>
              <h3>文字层与离线 OCR</h3>
            </div>
            <label className={`dual-layer-pdf-switch${running ? ' is-disabled' : ''}`}>
              <input
                type="checkbox"
                checked={state?.ocrEnabled ?? true}
                disabled={running || loading || !state}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void runAction('options', () => dualLayerPdfApi.setOptions({ ocrEnabled: enabled }), '保存参数失败');
                }}
              />
              <span>对图片/扫描页运行离线 OCR</span>
            </label>
          </div>
          <p className="dual-layer-pdf-hint">
            关闭后只保留原 PDF 的正文文字层，不做图片文字识别；不安装 OCR 依赖同样可以转换，缺模型时不会阻断整份文件。
          </p>
          <div className="dual-layer-pdf-env-grid">
            <div className="dual-layer-pdf-env-row">
              <div>
                <strong>PDF 页面渲染</strong>
                <small title={environment?.mutool.path || ''}>复用服务端打包的 mutool（150 dpi 输出页面图片）</small>
              </div>
              {!environment ? <span className="dual-layer-pdf-badge">检查中</span> : environment.mutool.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未找到 mutool</EnvBadge>}
            </div>
            <div className="dual-layer-pdf-env-row">
              <div>
                <strong>Word 转 PDF</strong>
                <small>doc / docx / wps 依赖服务端 LibreOffice 无头转换</small>
              </div>
              {!environment ? <span className="dual-layer-pdf-badge">检查中</span> : environment.libreoffice.available
                ? <EnvBadge ok>可用（LibreOffice）</EnvBadge>
                : <EnvBadge ok={false}>未安装 LibreOffice</EnvBadge>}
            </div>
            <div className="dual-layer-pdf-env-row">
              <div>
                <strong>离线 OCR 引擎</strong>
                <small>
                  {ocr?.available
                    ? `已安装 ${ocr.version ? `v${ocr.version}` : ''}${ocr.source === 'upload' ? '（管理员上传）' : '（YIBIAO_OCR_DIR）'}；模型：${ocr.models?.detection || '检测'} / ${ocr.models?.recognition || '识别'} / ${ocr.models?.orientation || '方向'}`
                    : ocr?.message || '未检测到文字识别组件'}
                </small>
              </div>
              {!environment ? <span className="dual-layer-pdf-badge">检查中</span> : ocr?.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未安装</EnvBadge>}
            </div>
            <div className="dual-layer-pdf-env-row">
              <div>
                <strong>Chromium 运行环境</strong>
                <small>离线 OCR 在无头 Chromium 中加载 onnxruntime-web 与 ocr-v1 模型</small>
              </div>
              {!environment ? <span className="dual-layer-pdf-badge">检查中</span> : environment.chromium.available
                ? <EnvBadge ok>可用</EnvBadge>
                : <EnvBadge ok={false}>未找到 Chromium</EnvBadge>}
            </div>
          </div>
          {environment && (!environment.mutool.available || !environment.chromium.available) ? (
            <p className="dual-layer-pdf-warning" role="status">
              {!environment.mutool.available ? 'PDF 渲染工具 mutool 不可用，无法开始转换：请设置 YIBIAO_MUTOOL_PATH 或检查镜像打包。' : ''}
              {!environment.mutool.available && !environment.chromium.available ? ' ' : ''}
              {!environment.chromium.available ? '未找到 Chromium：OCR 不可用（仍可生成保留正文文字层的双层 PDF）。' : ''}
            </p>
          ) : null}
          {environment && !environment.libreoffice.available ? (
            <p className="dual-layer-pdf-warning" role="status">
              未安装 LibreOffice：可转换 PDF，Word 文件会失败。安装 LibreOffice 并设置 YIBIAO_LIBREOFFICE_PATH 后可支持 Word。
            </p>
          ) : null}
          {ocr && !ocr.available ? (
            <p className="dual-layer-pdf-warning" role="status">
              {ocr.message}
              {` 支持上传 ocr-v1 依赖包（zip，当前包上限 ${formatBytes(ocr.limits.packageBytes)}），或由运维把解压后的目录配置到 YIBIAO_OCR_DIR。`}
            </p>
          ) : null}
          <div className="dual-layer-pdf-ocr-install">
            <div>
              <strong>文字识别组件（ocr-v1）</strong>
              <small>
                包格式与桌面端一致：onnxruntime-web 运行库 + PP-OCRv5 检测/识别模型 + 方向分类模型 + 字典。
                模型不随仓库分发，上传后保存到服务器数据目录，对所有项目生效。
              </small>
            </div>
            {isAdmin ? (
              <>
                <input
                  ref={ocrInputRef}
                  type="file"
                  className="dual-layer-pdf-hidden-input"
                  accept=".zip,application/zip"
                  onChange={(event) => void onPickOcrPackage(event)}
                />
                <button
                  type="button"
                  className="secondary-action"
                  disabled={installingOcr || running || !ocr?.canUpload}
                  onClick={() => ocrInputRef.current?.click()}
                >
                  {installingOcr ? '正在校验并安装…' : ocr?.available ? '更新 OCR 组件（zip）' : '上传 OCR 组件（zip）'}
                </button>
              </>
            ) : (
              <span className="dual-layer-pdf-readonly">仅管理员可以上传或更新文字识别组件</span>
            )}
          </div>
        </section>

        {state?.task ? <TaskPanel task={state.task} /> : null}

        <section className="panel dual-layer-pdf-card dual-layer-pdf-list-card">
          <div className="dual-layer-pdf-card-head">
            <div>
              <span className="dual-layer-pdf-kicker">03 · 转换队列</span>
              <h3>文件与结果</h3>
            </div>
            <span className="dual-layer-pdf-count">{items.length ? `${items.length} 份文件` : '暂无文件'}</span>
          </div>
          {!items.length ? (
            <div className="dual-layer-pdf-list-empty">还没有上传文件。添加 PDF 或 Word 后，会在上方队列中显示进度与警告。</div>
          ) : (
            <ul className="dual-layer-pdf-items">
              {items.map((item) => {
                const active = ACTIVE_STATUSES.includes(item.status);
                const progress = itemProgress(item);
                const actionDisabled = running || Boolean(busyAction);
                return (
                  <li key={item.id} className={`dual-layer-pdf-item is-${item.status}`}>
                    <div className="dual-layer-pdf-item-main">
                      <div className="dual-layer-pdf-item-title">
                        <strong title={item.fileName}>{item.fileName}</strong>
                        <span className={`dual-layer-pdf-status is-${item.status}`}>{STATUS_LABELS[item.status]}</span>
                        <small>{formatBytes(item.size)}{item.backendLabel ? ` · ${item.backendLabel}` : ''}</small>
                      </div>
                      <div className="dual-layer-pdf-item-desc">{describeItem(item)}</div>
                      {active || item.status === 'done' ? (
                        <ProgressBar value={progress} active={active} label={`${item.fileName} 转换进度`} />
                      ) : null}
                      {item.status === 'ocr' && item.ocrFailedPages > 0 ? (
                        <div className="dual-layer-pdf-item-warning">已有 {item.ocrFailedPages} 页图片文字识别失败</div>
                      ) : null}
                      {item.warnings.map((warning) => (
                        <div key={warning} className="dual-layer-pdf-item-warning" role="status">{warning}</div>
                      ))}
                      {item.status === 'done' && item.outputName ? (
                        <div className="dual-layer-pdf-item-output" title={item.outputName}>
                          双层 PDF：{item.outputName}
                          {item.ocrImagePages > 0 ? `（含 ${item.ocrImagePages} 页图片${item.ocrFailedPages ? `，${item.ocrFailedPages} 页 OCR 失败` : '，已执行 OCR'}）` : ''}
                        </div>
                      ) : null}
                    </div>
                    <div className="dual-layer-pdf-item-actions">
                      {item.status === 'done' ? (
                        <button
                          type="button"
                          className="primary-action dual-layer-pdf-download"
                          disabled={busyAction === `download-${item.id}`}
                          onClick={() => void runAction(`download-${item.id}`, () => dualLayerPdfApi.download(item.id, item.outputName), '下载失败')}
                        >
                          下载 PDF
                        </button>
                      ) : null}
                      {item.status === 'error' || item.status === 'canceled' ? (
                        <button
                          type="button"
                          className="text-button"
                          disabled={actionDisabled}
                          onClick={() => void runAction(`retry-${item.id}`, () => dualLayerPdfApi.retry(item.id), '重试失败')}
                        >
                          重试
                        </button>
                      ) : null}
                      {!active ? (
                        <button
                          type="button"
                          className="text-button is-danger"
                          disabled={actionDisabled}
                          onClick={() => void runAction(`remove-${item.id}`, () => dualLayerPdfApi.remove(item.id), '移除失败')}
                        >
                          移除
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <footer className="dual-layer-pdf-footer">
        <div className="dual-layer-pdf-footer-note">
          {state?.running
            ? `${canceling ? '正在取消…' : '任务运行中'} · 已完成 ${doneCount}/${items.length} 份 · 离开页面任务仍会继续`
            : pendingCount
              ? `${pendingCount} 份文件等待转换`
              : '所有文件已处理完成'}
        </div>
        <div className="dual-layer-pdf-footer-actions">
          {state?.running ? (
            <button
              type="button"
              className="danger-action"
              disabled={canceling || busyAction === 'cancel'}
              onClick={() => void runAction('cancel', () => dualLayerPdfApi.cancel(), '取消失败')}
            >
              {canceling ? '正在取消…' : '取消任务'}
            </button>
          ) : (
            <button
              type="button"
              className="primary-action"
              disabled={!pendingCount || loading || busyAction === 'start' || (environment ? !environment.mutool.available : false)}
              title={environment && !environment.mutool.available ? 'PDF 渲染工具 mutool 不可用' : undefined}
              onClick={() => void runAction('start', () => dualLayerPdfApi.start(), '开始转换失败')}
            >
              {busyAction === 'start' ? '正在启动…' : '开始转换'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

export default DualLayerPdfPage;
