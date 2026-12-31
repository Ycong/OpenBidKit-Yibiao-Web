// 双层 PDF / 离线 OCR 项目级服务：
// - 状态持久化到 <项目 workspace>/dual-layer-pdf/state.json，源文件与输出文件都在项目工作区内；
// - 同一项目同一时间只跑一个转换任务，支持取消当前任务、失败项重试、删除文件；
// - 进度经 SSE 通道 dual-layer-pdf 推送完整状态，前端另以 GET state 兜底。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createWorkspacePaths } from '../document/paths';
import { eventBus } from '../events/bus';
import { convertToDualLayerPdf, SOURCE_EXTENSIONS, type ConvertDeps } from './convert';
import { createWorkDir, getRenderEnvironment, isAbortError } from './render';
import { describeOcrEnvironment, installOcrPackage, resolveInside } from './ocrPackage';
import type { DualLayerPdfEnvironment, DualLayerPdfItem, DualLayerPdfState, DualLayerPdfTaskState } from './types';

export const DUAL_LAYER_PDF_CHANNEL = 'dual-layer-pdf';
export const DUAL_LAYER_PDF_DIR = 'dual-layer-pdf';
export const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_TASK_LOGS = 200;
const ACTIVE_STATUSES: DualLayerPdfItem['status'][] = ['converting', 'rendering', 'ocr'];

interface PersistedState {
  items: DualLayerPdfItem[];
  task: DualLayerPdfTaskState | null;
  ocrEnabled: boolean;
  pdfEnabled: boolean;
  imageZipEnabled: boolean;
}

interface ActiveJob {
  abort: AbortController;
  task: DualLayerPdfTaskState;
}

export interface UploadedSource {
  fileName: string;
  buffer: Buffer;
}

export interface UploadResult {
  items: DualLayerPdfItem[];
  errors: string[];
}

export interface ServiceOptions {
  deps?: Partial<ConvertDeps>;
  workspaceDir?: (projectId: number) => string;
  now?: () => Date;
  randomId?: () => string;
}

function errorMessage(error: unknown, fallback = '操作失败'): string {
  return error instanceof Error && error.message ? error.message : String(error || fallback);
}

function sanitizeFileName(fileName: string): string {
  const base = path.basename(String(fileName || '').replace(/\\/g, '/')).replace(/[\0-\x1f]/g, '').trim();
  return base || '未命名';
}

function hasPdfHeader(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

function hasZipHeader(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);
}

function hasOleHeader(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
}

/** 校验上传文件类型与文件头（PDF / DOCX / 旧版 DOC、WPS）。 */
export function validateSourceFile(fileName: string, buffer: Buffer): { ext: string; fileName: string } {
  const safeName = sanitizeFileName(fileName);
  const ext = path.extname(safeName).toLowerCase();
  if (!SOURCE_EXTENSIONS.includes(ext)) {
    throw new Error(`不支持的文件类型：${safeName}（仅支持 PDF、DOCX、DOC、WPS）`);
  }
  if (!buffer?.length) throw new Error(`${safeName} 是空文件`);
  if (buffer.length > MAX_SOURCE_BYTES) throw new Error(`${safeName} 过大（上限 ${MAX_SOURCE_BYTES / 1024 / 1024} MB）`);
  if (ext === '.pdf') {
    if (!hasPdfHeader(buffer)) throw new Error(`${safeName} 不是有效的 PDF（缺少 %PDF- 文件头）`);
  } else if (ext === '.docx') {
    if (!hasZipHeader(buffer)) throw new Error(`${safeName} 不是有效的 DOCX（缺少 ZIP 文件头）`);
  } else if (!hasZipHeader(buffer) && !hasOleHeader(buffer)) {
    throw new Error(`${safeName} 不是有效的 Word 文档（既不是 ZIP 也不是 OLE 文件）`);
  }
  return { ext, fileName: safeName };
}

export class DualLayerPdfService {
  private readonly deps: Partial<ConvertDeps>;
  private readonly workspaceDir: (projectId: number) => string;
  private readonly now: () => Date;
  private readonly randomId: () => string;
  private readonly states = new Map<number, PersistedState>();
  private readonly active = new Map<number, ActiveJob>();
  private readonly writeChains = new Map<number, Promise<void>>();

  constructor(options: ServiceOptions = {}) {
    this.deps = options.deps || {};
    this.workspaceDir = options.workspaceDir || ((projectId) => createWorkspacePaths(projectId).workspaceDir);
    this.now = options.now || (() => new Date());
    this.randomId = options.randomId || (() => crypto.randomUUID());
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private projectDir(projectId: number): string {
    return path.join(this.workspaceDir(projectId), DUAL_LAYER_PDF_DIR);
  }

  private sourcesDir(projectId: number): string {
    return path.join(this.projectDir(projectId), 'sources');
  }

  private outputsDir(projectId: number): string {
    return path.join(this.projectDir(projectId), 'outputs');
  }

  private stateFile(projectId: number): string {
    return path.join(this.projectDir(projectId), 'state.json');
  }

  private emptyState(): PersistedState {
    return { items: [], task: null, ocrEnabled: true, pdfEnabled: true, imageZipEnabled: false };
  }

  private async loadPersisted(projectId: number): Promise<PersistedState> {
    const cached = this.states.get(projectId);
    if (cached) return cached;
    const state = this.emptyState();
    try {
      const raw = JSON.parse(await fs.promises.readFile(this.stateFile(projectId), 'utf-8')) as Partial<PersistedState>;
      if (Array.isArray(raw.items)) state.items = raw.items.filter((item): item is DualLayerPdfItem => Boolean(item && item.id && item.fileName));
      if (raw.task && typeof raw.task === 'object') state.task = raw.task as DualLayerPdfTaskState;
      state.ocrEnabled = raw.ocrEnabled !== false;
      state.pdfEnabled = raw.pdfEnabled !== false;
      state.imageZipEnabled = raw.imageZipEnabled === true;
      for (const item of state.items) {
        if (typeof item.imageZipPath !== 'string') item.imageZipPath = '';
        if (typeof item.imageZipName !== 'string') item.imageZipName = '';
      }
    } catch {
      /* 首次使用或文件损坏时从空状态开始 */
    }
    // 进程重启后，上次遗留的 running/active 状态没有对应任务，标记为中断，用户可重试。
    if (!this.active.has(projectId)) {
      for (const item of state.items) {
        if (ACTIVE_STATUSES.includes(item.status)) {
          item.status = 'error';
          item.message = '服务重启或任务中断，请重试';
          item.updatedAt = this.timestamp();
        }
      }
      if (state.task && state.task.status === 'running') {
        state.task.status = 'error';
        state.task.error = '服务重启或任务中断';
        state.task.message = '任务已中断';
        state.task.updatedAt = this.timestamp();
      }
    }
    this.states.set(projectId, state);
    return state;
  }

  private async persist(projectId: number, state: PersistedState): Promise<void> {
    const file = this.stateFile(projectId);
    const snapshot = JSON.stringify(state, null, 2);
    const previous = this.writeChains.get(projectId) || Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.promises.writeFile(temp, snapshot, 'utf-8');
      await fs.promises.rename(temp, file);
    });
    this.writeChains.set(projectId, next);
    await next;
  }

  private toPublicState(projectId: number, state: PersistedState): DualLayerPdfState {
    const active = this.active.get(projectId);
    return {
      running: Boolean(active),
      canceling: Boolean(active?.abort.signal.aborted),
      ocrEnabled: state.ocrEnabled,
      pdfEnabled: state.pdfEnabled,
      imageZipEnabled: state.imageZipEnabled,
      task: state.task ? { ...state.task, logs: [...state.task.logs] } : null,
      items: state.items.map((item) => ({ ...item, warnings: [...item.warnings] })),
    };
  }

  private async saveAndEmit(projectId: number, state: PersistedState): Promise<void> {
    await this.persist(projectId, state);
    eventBus.emit(String(projectId), DUAL_LAYER_PDF_CHANNEL, { state: this.toPublicState(projectId, state) });
  }

  private appendTaskLog(task: DualLayerPdfTaskState, message: string | undefined): void {
    const text = String(message || '').trim().slice(0, 500);
    if (!text || task.logs[task.logs.length - 1] === text) return;
    task.logs.push(text);
    if (task.logs.length > MAX_TASK_LOGS) task.logs.splice(0, task.logs.length - MAX_TASK_LOGS);
  }

  async getState(projectId: number): Promise<DualLayerPdfState> {
    return this.toPublicState(projectId, await this.loadPersisted(projectId));
  }

  async uploadFiles(projectId: number, files: UploadedSource[]): Promise<UploadResult> {
    const state = await this.loadPersisted(projectId);
    const items: DualLayerPdfItem[] = [];
    const errors: string[] = [];
    for (const file of files || []) {
      try {
        const normalized = validateSourceFile(file.fileName, file.buffer);
        const id = this.randomId();
        const relativePath = `${DUAL_LAYER_PDF_DIR}/sources/${id}${normalized.ext}`;
        const absolutePath = resolveInside(this.projectDir(projectId), `sources/${id}${normalized.ext}`);
        await fs.promises.mkdir(this.sourcesDir(projectId), { recursive: true });
        await fs.promises.writeFile(absolutePath, file.buffer);
        const timestamp = this.timestamp();
        const item: DualLayerPdfItem = {
          id,
          fileName: normalized.fileName,
          sourcePath: relativePath,
          ext: normalized.ext,
          size: file.buffer.length,
          status: 'pending',
          pageCount: 0,
          pageDone: 0,
          backendLabel: '',
          outputPath: '',
          outputName: '',
          imageZipPath: '',
          imageZipName: '',
          message: '',
          warnings: [],
          ocrImagePages: 0,
          ocrFailedPages: 0,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        state.items.push(item);
        items.push(item);
      } catch (error) {
        errors.push(`${file?.fileName || '文件'}：${errorMessage(error)}`);
      }
    }
    if (items.length) await this.saveAndEmit(projectId, state);
    return { items: items.map((item) => ({ ...item })), errors };
  }

  async removeItem(projectId: number, itemId: string): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    const item = state.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error('文件不存在');
    if (ACTIVE_STATUSES.includes(item.status)) throw new Error('正在处理的文件不能移除，请先取消任务');
    await this.deleteItemFiles(projectId, item);
    state.items = state.items.filter((entry) => entry.id !== itemId);
    await this.saveAndEmit(projectId, state);
    return this.toPublicState(projectId, state);
  }

  async clear(projectId: number): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    const kept: DualLayerPdfItem[] = [];
    for (const item of state.items) {
      if (ACTIVE_STATUSES.includes(item.status)) {
        kept.push(item);
      } else {
        await this.deleteItemFiles(projectId, item).catch(() => undefined);
      }
    }
    state.items = kept;
    await this.saveAndEmit(projectId, state);
    return this.toPublicState(projectId, state);
  }

  private async deleteItemFiles(projectId: number, item: DualLayerPdfItem): Promise<void> {
    const workspace = this.workspaceDir(projectId);
    for (const relative of [item.sourcePath, item.outputPath, item.imageZipPath]) {
      if (!relative) continue;
      let target = '';
      try {
        target = resolveInside(workspace, relative);
      } catch {
        continue;
      }
      await fs.promises.rm(target, { force: true }).catch(() => undefined);
    }
  }

  async retryItem(projectId: number, itemId: string): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    const item = state.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error('文件不存在');
    if (!['error', 'canceled'].includes(item.status)) throw new Error('只有失败或已取消的文件可以重试');
    item.status = 'pending';
    item.message = '';
    item.warnings = [];
    item.pageCount = 0;
    item.pageDone = 0;
    item.ocrImagePages = 0;
    item.ocrFailedPages = 0;
    item.imageZipPath = '';
    item.imageZipName = '';
    item.updatedAt = this.timestamp();
    await this.saveAndEmit(projectId, state);
    return this.start(projectId);
  }

  async start(projectId: number): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    if (this.active.has(projectId)) throw new Error('当前已有转换任务正在运行，请等待完成或先取消');
    const pending = state.items.filter((item) => item.status === 'pending');
    if (!pending.length) return this.toPublicState(projectId, state);

    const timestamp = this.timestamp();
    const task: DualLayerPdfTaskState = {
      taskId: `dual-layer-pdf-${this.randomId()}`,
      status: 'running',
      progress: 0,
      message: `准备转换 ${pending.length} 个文件`,
      logs: [],
      startedAt: timestamp,
      updatedAt: timestamp,
    };
    this.appendTaskLog(task, task.message);
    const job: ActiveJob = { abort: new AbortController(), task };
    this.active.set(projectId, job);
    state.task = task;
    await this.saveAndEmit(projectId, state);
    void this.runQueue(projectId, state, job);
    return this.toPublicState(projectId, state);
  }

  /** 修改处理参数；任务运行期间禁止修改，避免同一批文件参数不一致。 */
  async setOcrEnabled(projectId: number, enabled: boolean): Promise<DualLayerPdfState> {
    return this.setOptions(projectId, { ocrEnabled: enabled });
  }

  /** 修改处理参数（离线 OCR、双层 PDF 与逐页图片 ZIP）。 */
  async setOptions(
    projectId: number,
    options: { ocrEnabled?: boolean; pdfEnabled?: boolean; imageZipEnabled?: boolean },
  ): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    if (this.active.has(projectId)) throw new Error('任务运行中不能修改参数，请等待完成或先取消');
    if (typeof options.ocrEnabled === 'boolean') state.ocrEnabled = options.ocrEnabled;
    if (typeof options.pdfEnabled === 'boolean') state.pdfEnabled = options.pdfEnabled;
    if (typeof options.imageZipEnabled === 'boolean') state.imageZipEnabled = options.imageZipEnabled;
    if (!state.pdfEnabled && !state.imageZipEnabled) throw new Error('请至少选择生成双层 PDF 或逐页图片 ZIP');
    await this.saveAndEmit(projectId, state);
    return this.toPublicState(projectId, state);
  }

  async cancel(projectId: number): Promise<DualLayerPdfState> {
    const state = await this.loadPersisted(projectId);
    const job = this.active.get(projectId);
    if (job && !job.abort.signal.aborted) {
      job.abort.abort();
      job.task.message = '正在取消当前任务…';
      job.task.updatedAt = this.timestamp();
      this.appendTaskLog(job.task, job.task.message);
      await this.saveAndEmit(projectId, state);
    }
    return this.toPublicState(projectId, state);
  }

  private async runQueue(projectId: number, state: PersistedState, job: ActiveJob): Promise<void> {
    const { task, abort } = job;
    let failed = 0;
    try {
      for (;;) {
        if (abort.signal.aborted) break;
        const next = state.items.find((item) => item.status === 'pending');
        if (!next) break;
        try {
          await this.processItem(projectId, state, next, task, abort.signal);
        } catch (error) {
          if (isAbortError(error) || abort.signal.aborted) {
            next.status = 'canceled';
            next.message = '';
            next.updatedAt = this.timestamp();
          } else {
            failed += 1;
            next.status = 'error';
            next.message = errorMessage(error, '转换失败');
            next.updatedAt = this.timestamp();
            this.appendTaskLog(task, `${next.fileName}：${next.message}`);
          }
          await this.saveAndEmit(projectId, state);
        }
      }
      if (abort.signal.aborted) {
        task.status = 'canceled';
        task.progress = 0;
        task.message = '已取消';
        task.updatedAt = this.timestamp();
        this.appendTaskLog(task, '任务已取消');
        // 未开始的 pending 文件保留，取消后可重新开始。
      } else if (failed > 0) {
        task.status = 'error';
        task.progress = 100;
        task.message = `完成，但有 ${failed} 个文件失败`;
        task.error = task.message;
        task.updatedAt = this.timestamp();
        this.appendTaskLog(task, task.message);
      } else {
        task.status = 'success';
        task.progress = 100;
        task.message = '转换完成';
        task.updatedAt = this.timestamp();
        this.appendTaskLog(task, task.message);
      }
    } finally {
      this.active.delete(projectId);
      state.task = task;
      await this.saveAndEmit(projectId, state).catch(() => undefined);
    }
  }

  private async processItem(
    projectId: number,
    state: PersistedState,
    item: DualLayerPdfItem,
    task: DualLayerPdfTaskState,
    signal: AbortSignal,
  ): Promise<void> {
    const workspace = this.workspaceDir(projectId);
    const sourcePath = resolveInside(workspace, item.sourcePath);
    const workDir = await createWorkDir();
    const outputRelative = `${DUAL_LAYER_PDF_DIR}/outputs/${item.id}.pdf`;
    const outputPath = resolveInside(workspace, outputRelative);
    const imageZipRelative = `${DUAL_LAYER_PDF_DIR}/outputs/${item.id}.images.zip`;
    const imageZipPath = resolveInside(workspace, imageZipRelative);
    const pdfEnabled = state.pdfEnabled;
    const imageZipEnabled = state.imageZipEnabled;
    await fs.promises.mkdir(this.outputsDir(projectId), { recursive: true });
    const baseName = path.parse(item.fileName).name;
    item.status = 'converting';
    item.message = '';
    item.warnings = [];
    item.pageCount = 0;
    item.pageDone = 0;
    item.backendLabel = '';
    item.outputPath = '';
    item.outputName = pdfEnabled ? `${baseName}.pdf` : '';
    item.imageZipPath = '';
    item.imageZipName = imageZipEnabled ? `${baseName}_图片.zip` : '';
    item.ocrImagePages = 0;
    item.ocrFailedPages = 0;
    item.updatedAt = this.timestamp();
    task.message = `正在处理 ${item.fileName}`;
    task.progress = 5;
    task.updatedAt = this.timestamp();
    this.appendTaskLog(task, `开始处理：${item.fileName}`);
    await this.saveAndEmit(projectId, state);
    try {
      const result = await convertToDualLayerPdf({
        sourcePath,
        outputPath,
        workDir,
        title: baseName,
        ocrEnabled: pdfEnabled && state.ocrEnabled,
        outputPdfEnabled: pdfEnabled,
        pageImagesZipPath: imageZipEnabled ? imageZipPath : undefined,
        signal,
        deps: this.deps,
        onProgress: async (progress) => {
          if (progress.status) item.status = progress.status;
          if (typeof progress.pageCount === 'number') item.pageCount = progress.pageCount;
          if (typeof progress.pageDone === 'number') item.pageDone = progress.pageDone;
          if (progress.backendLabel) item.backendLabel = progress.backendLabel;
          item.updatedAt = this.timestamp();
          if (item.status === 'converting') task.progress = 10;
          else if (item.status === 'ocr') {
            task.progress = 20 + (item.pageCount ? (item.pageDone / item.pageCount) * 40 : 0);
          } else {
            task.progress = 20 + (item.pageCount ? (item.pageDone / item.pageCount) * 70 : 0);
          }
          task.message = `正在处理 ${item.fileName}（${item.pageDone}/${item.pageCount || '?'} 页）`;
          task.updatedAt = this.timestamp();
          await this.saveAndEmit(projectId, state);
        },
      });
      item.status = 'done';
      item.pageCount = result.pageCount;
      item.pageDone = result.pageCount;
      item.backendLabel = result.backendLabel;
      item.outputPath = pdfEnabled ? outputRelative : '';
      if (imageZipEnabled) item.imageZipPath = imageZipRelative;
      item.warnings = result.warnings;
      item.ocrImagePages = result.ocrImagePages;
      item.ocrFailedPages = result.ocrFailedPages;
      item.message = '';
      item.updatedAt = this.timestamp();
      task.progress = 100;
      task.message = `已完成 ${item.fileName}`;
      task.updatedAt = this.timestamp();
      const outputDescription = [
        pdfEnabled ? `双层 PDF${result.ocrUsed ? '（已叠加离线 OCR 文字）' : ''}` : '',
        imageZipEnabled ? '逐页图片 ZIP' : '',
      ].filter(Boolean).join('、');
      this.appendTaskLog(task, `完成：${item.fileName}（${result.pageCount} 页，已生成${outputDescription}）`);
      if (item.imageZipPath) this.appendTaskLog(task, `已生成逐页图片 ZIP：${item.imageZipName}（${result.pageCount} 页）`);
      for (const warning of result.warnings) this.appendTaskLog(task, warning);
      await this.saveAndEmit(projectId, state);
    } catch (error) {
      await fs.promises.rm(outputPath, { force: true }).catch(() => undefined);
      await fs.promises.rm(imageZipPath, { force: true }).catch(() => undefined);
      item.outputPath = '';
      item.imageZipPath = '';
      item.imageZipName = '';
      throw error;
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async resolveDownload(projectId: number, itemId: string): Promise<{ path: string; fileName: string }> {
    const state = await this.loadPersisted(projectId);
    const item = state.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error('文件不存在');
    if (item.status !== 'done' || !item.outputPath) throw new Error('文件尚未转换完成');
    const workspace = this.workspaceDir(projectId);
    const target = resolveInside(workspace, item.outputPath);
    if (!fs.existsSync(target)) throw new Error('输出文件不存在，请重新转换');
    return { path: target, fileName: item.outputName || `${path.parse(item.fileName).name}.pdf` };
  }

  /** 读取逐页图片 ZIP 下载信息（仅当转换成功且启用了图片 ZIP 输出）。 */
  async resolveImageZipDownload(projectId: number, itemId: string): Promise<{ path: string; fileName: string }> {
    const state = await this.loadPersisted(projectId);
    const item = state.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error('文件不存在');
    if (item.status !== 'done') throw new Error('文件尚未转换完成');
    if (!item.imageZipPath) throw new Error('该文件未生成逐页图片 ZIP，请先开启逐页图片 ZIP 后重新转换');
    const workspace = this.workspaceDir(projectId);
    const target = resolveInside(workspace, item.imageZipPath);
    if (!fs.existsSync(target)) throw new Error('逐页图片 ZIP 不存在，请重新转换');
    return { path: target, fileName: item.imageZipName || `${path.parse(item.fileName).name}_图片.zip` };
  }

  getEnvironment(): DualLayerPdfEnvironment {
    const render = getRenderEnvironment();
    return {
      ...render,
      ocr: describeOcrEnvironment(),
    };
  }

  async installOcrPackage(zipBytes: Buffer): Promise<DualLayerPdfEnvironment> {
    await installOcrPackage(zipBytes);
    return this.getEnvironment();
  }

}

export function createDualLayerPdfService(options: ServiceOptions = {}): DualLayerPdfService {
  return new DualLayerPdfService(options);
}
