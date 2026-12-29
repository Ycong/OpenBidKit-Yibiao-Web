// OpenXmlHelper 服务层（移植自桌面 client/electron/services/openXmlHelperService.cjs）。
// 与桌面差异：
//  - 桌面单用户单工作区（userData/workspace）；Web 多项目 → 每个工作区目录独立持有 main/preview 两个助手进程；
//  - 二进制路径由 env YIBIAO_OPENXML_HELPER_PATH 指定，未配置时按候选路径查找；
//  - 开发态不 dotnet build（Web 镜像直接内置已编译 Linux 二进制）；
//  - 日志走 Fastify/console，不落 JSONL 文件。
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import {
  createHelperRunner,
  OPENXML_ENVIRONMENT_ERROR_CODE,
  type HelperRunner,
  type OpenXmlLogFn,
  type RunJobOptions,
  type RunJobResult,
} from './helperRunner';
import { buildChromeAssets, buildChromeAssetsPayload } from './chromeAssets';

export { OPENXML_ENVIRONMENT_ERROR_CODE };
export type { OpenXmlLogFn, RunJobOptions, RunJobResult };

const PING_TIMEOUT_MS = 15000;
const TEMPLATE_PREVIEW_TIMEOUT_MS = 120000;
const WHOLE_DOCUMENT_TIMEOUT_MS = 30 * 60 * 1000;
const FILL_TOC_TIMEOUT_MS = 10 * 60 * 1000;
const GEN_CHARTS_TIMEOUT_MS = 20 * 60 * 1000;
const BLIND_CHECK_TIMEOUT_MS = 10 * 60 * 1000;
const TEMPLATE_PREVIEW_FILE = 'preview.docx';

/** 解析 OpenXmlHelper 可执行文件路径：env 优先，其次容器/仓库/测试机常见位置。 */
export function resolveOpenXmlHelperPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.YIBIAO_OPENXML_HELPER_PATH || '').trim();
  if (configured) return configured;
  const candidates = [
    '/app/vendor/openxml-tools/openxmlhelper',
    path.resolve(process.cwd(), 'vendor/openxml-tools/linux-x64/openxmlhelper'),
    path.resolve(process.cwd(), 'server/vendor/openxml-tools/linux-x64/openxmlhelper'),
    path.resolve(process.cwd(), '../server/vendor/openxml-tools/linux-x64/openxmlhelper'),
    '/opt/yibiao-headless/openxml-tools/linux-x64/openxmlhelper',
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

export function isOpenXmlHelperAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  const executable = resolveOpenXmlHelperPath(env);
  try {
    return fs.existsSync(executable);
  } catch {
    return false;
  }
}

export interface BusinessTemplateRequest {
  input: string;
  chapters: Array<Record<string, unknown>>;
}

export interface ExternalChapterRequest {
  id: string;
  input: string;
}

export interface CreateRestrictedHtmlDocxOptions {
  /** 把 HTML 里 data-yb-asset-ref 引用的图片复制进任务临时目录（工作区相对路径校验）。 */
  copyAssets?: boolean;
  /** 图片根目录（绝对路径）；copyAssets 时从它复制。 */
  assetRoot?: string;
  /** 直接提供图片字节（键为 data-yb-asset-ref）。 */
  assets?: Map<string, Buffer>;
  /** 整本导出（按程序标记的样式范围排版）。 */
  wholeDocument?: boolean;
  businessTemplate?: BusinessTemplateRequest;
  externalChapters?: ExternalChapterRequest[];
  tocMeasure?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CreateRestrictedHtmlDocxResult {
  bytes: Buffer;
  roles: unknown[];
  imageWarnings: unknown[];
  businessFieldIds: string[];
  businessWarnings: string[];
  pendingMarkCount: number;
  toc: Record<string, unknown> | null;
  tocOnlyBytes: Buffer | null;
  pageRefs: Record<string, unknown> | null;
}

export interface FillTocPageNumbersResult {
  bytes: Buffer;
  missingCount: number;
  refMissingCount: number;
}

export interface ListBlocksSource {
  path: string;
  blocks: Array<{
    index: number;
    kind: string;
    heading: boolean;
    outline_level: number;
    empty: boolean;
    page_break?: boolean;
    section_break?: boolean;
    text: string;
  }>;
}

/** read-template-layout 产出的版式（字段为 snake_case，与原模板一致）。 */
export interface TemplateLayoutFile {
  version?: number;
  base_size: number;
  blocks: Array<Record<string, unknown>>;
}

/** append-generated-chapters 写出的生成章节范围与字段定义。 */
export interface GeneratedChaptersFile {
  chapters?: Array<{ id: string; start_block: number; end_block: number }>;
  fields?: Array<Record<string, unknown>>;
}

/** 暗标检查类 job（blind-check-inspect/fix/edit/dump）统一返回报告与原始结果。 */
export interface BlindCheckJobResult {
  report: Record<string, unknown>;
  result: RunJobResult;
}

export interface OpenXmlHelperService {
  readonly executablePath: string;
  isAvailable(): boolean;
  ping(workspaceDir: string, signal?: AbortSignal): Promise<RunJobResult>;
  runJob(workspaceDir: string, options: RunJobOptions): Promise<RunJobResult>;
  hasActiveJobs(workspaceDir?: string): boolean;
  /** 列出招标原件 Word 的段落/表格块（list-blocks）。 */
  listBlocks(workspaceDir: string, sources: string[], options?: { signal?: AbortSignal }): Promise<{ sources: ListBlocksSource[]; blockCount: number }>;
  /** 扫描投标模板待填候选字段（scan-template-fields），返回 candidates JSON 与模板正文文本。 */
  scanTemplateFields(workspaceDir: string, input: string, options?: { signal?: AbortSignal }): Promise<{ payload: Record<string, unknown>; templateText: string }>;
  /** 读取投标模板版式（read-template-layout），供前端按原段落/表格还原预览。 */
  readTemplateLayout(workspaceDir: string, input: string, options?: { signal?: AbortSignal }): Promise<TemplateLayoutFile>;
  /** 以空白底稿为基准写入字段值（fill-template-fields），输出到 output 相对路径。 */
  fillTemplateFields(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<RunJobResult>;
  /** 按候选分类把模板源文件转成带字段内容控件的最终模板（apply-template-fields），并写出字段清单；附带效果正文 previewText。 */
  applyTemplateFields(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<RunJobResult & { previewText?: string }>;
  createRestrictedHtmlDocx(
    workspaceDir: string,
    html: string,
    exportFormat: Record<string, unknown> | null | undefined,
    options?: CreateRestrictedHtmlDocxOptions,
  ): Promise<CreateRestrictedHtmlDocxResult>;
  fillTocPageNumbers(
    workspaceDir: string,
    bytes: Buffer,
    pageNumbers: Record<string, string> | null,
    pageRefs?: Record<string, string> | null,
    options?: { signal?: AbortSignal },
  ): Promise<FillTocPageNumbersResult>;
  createTemplateChapterDocx(
    workspaceDir: string,
    args: { input: string; startBlock: number; endBlock: number },
    options?: { signal?: AbortSignal },
  ): Promise<Buffer>;
  /** 把生成的商务章节追加到提取底稿末尾（append-generated-chapters），返回章节块范围与字段定义。 */
  appendGeneratedChapters(
    workspaceDir: string,
    request: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<RunJobResult & { chapters: NonNullable<GeneratedChaptersFile['chapters']>; fields: NonNullable<GeneratedChaptersFile['fields']> }>;
  /** 把受限 HTML 插入 Word 的指定块级内容控件（insert-body-html，原地改写 input 文件）。 */
  insertBodyHtml(
    workspaceDir: string,
    request: { input: string; target_id: string; image_max_width_percent: number; html: string },
    options?: { signal?: AbortSignal },
  ): Promise<RunJobResult & { imageWarnings: unknown[] }>;
  /** 暗标检查（blind-check-inspect），返回检查报告。 */
  blindCheckInspect(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<BlindCheckJobResult>;
  /** 暗标一键修复（blind-check-fix），返回修复报告（含修复后复查结果）。 */
  blindCheckFix(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<BlindCheckJobResult>;
  /** 暗标文字级复核修改（blind-check-edit），原地改写目标文档。 */
  blindCheckEdit(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<BlindCheckJobResult>;
  /** 导出标书结构化 dump，供暗标复核定位（blind-check-dump）。 */
  blindCheckDump(workspaceDir: string, request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<BlindCheckJobResult>;
  close(): Promise<void>;
}

export interface CreateOpenXmlHelperServiceOptions {
  executablePath?: string;
  writeLog?: OpenXmlLogFn;
}

async function removeDirQuietly(target: string | null | undefined): Promise<void> {
  if (!target) return;
  await fs.promises.rm(target, { recursive: true, force: true }).catch(() => undefined);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

function imageMimeType(reference: string): string | null {
  return IMAGE_MIME_BY_EXT[path.extname(reference).toLowerCase()] || null;
}

/** 与桌面 createRestrictedHtmlDocx 的 copyAssets 分支一致：只允许图片根目录内的相对引用。 */
function stageReferencedAssets(
  workspaceDir: string,
  html: string,
  options: CreateRestrictedHtmlDocxOptions,
): { assetRoot: string; assetTypes: Record<string, string>; cleanup: () => Promise<void> } | null {
  if (!options.copyAssets) return null;
  const workspace = path.resolve(workspaceDir);
  fs.mkdirSync(workspace, { recursive: true });
  const temporaryAssets = fs.mkdtempSync(path.join(workspace, 'restricted-html-assets-'));
  const assetTypes: Record<string, string> = {};
  try {
    const $ = cheerio.load(html, null, false);
    const references = new Set<string>();
    $('img').toArray().forEach((element) => {
      const ref = $(element).attr('data-yb-asset-ref');
      if (ref) references.add(ref);
    });
    for (const reference of references) {
      if (!reference || reference.includes('\\') || path.isAbsolute(reference) || reference.includes(':') || reference.split('/').includes('..')) {
        throw new Error(`Word 配图引用必须是图片根目录内的相对路径，当前为：${reference || '（空）'}`);
      }
      const target = path.join(temporaryAssets, reference);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const bytes = options.assets?.get(reference);
      if (bytes) {
        fs.writeFileSync(target, bytes);
      } else {
        const source = options.assetRoot ? path.resolve(options.assetRoot) : workspace;
        fs.copyFileSync(path.join(source, reference), target);
      }
      const type = imageMimeType(reference);
      if (type) assetTypes[reference] = type;
    }
    return {
      assetRoot: path.basename(temporaryAssets),
      assetTypes,
      cleanup: () => removeDirQuietly(temporaryAssets),
    };
  } catch (error) {
    void removeDirQuietly(temporaryAssets);
    throw error;
  }
}

export function createOpenXmlHelperService(options: CreateOpenXmlHelperServiceOptions = {}): OpenXmlHelperService {
  const executablePath = options.executablePath || resolveOpenXmlHelperPath();
  const writeLog: OpenXmlLogFn = options.writeLog || ((event, payload) => {
    if (process.env.YIBIAO_OPENXML_DEBUG === '1') {
      console.log(`[openxml] ${event}`, payload || {});
    }
  });

  interface WorkspaceRunners {
    main: HelperRunner;
    preview: HelperRunner;
  }
  const runnersByWorkspace = new Map<string, WorkspaceRunners>();
  let activeJobCount = 0;

  function runnersFor(workspaceDir: string): WorkspaceRunners {
    const resolved = path.resolve(workspaceDir);
    let runners = runnersByWorkspace.get(resolved);
    if (!runners) {
      runners = {
        main: createHelperRunner({ workspaceDir: resolved, executablePath, name: 'main', writeLog }),
        preview: createHelperRunner({ workspaceDir: resolved, executablePath, name: 'preview', writeLog }),
      };
      runnersByWorkspace.set(resolved, runners);
    }
    return runners;
  }

  function isAvailable(): boolean {
    try {
      return fs.existsSync(executablePath);
    } catch {
      return false;
    }
  }

  function assertAvailable(): void {
    if (!isAvailable()) {
      const error = new Error(`Open XML 助手尚未安装：${executablePath}`) as Error & { code?: string };
      error.code = OPENXML_ENVIRONMENT_ERROR_CODE;
      throw error;
    }
  }

  async function ping(workspaceDir: string, signal?: AbortSignal): Promise<RunJobResult> {
    assertAvailable();
    return runnersFor(workspaceDir).main.runJob({ action: 'ping', timeoutMs: PING_TIMEOUT_MS, signal });
  }

  async function runJob(workspaceDir: string, jobOptions: RunJobOptions): Promise<RunJobResult> {
    assertAvailable();
    activeJobCount += 1;
    try {
      return await runnersFor(workspaceDir).main.runJob(jobOptions);
    } finally {
      activeJobCount -= 1;
    }
  }

  async function listBlocks(
    workspaceDir: string,
    sources: string[],
    listOptions: { signal?: AbortSignal } = {},
  ): Promise<{ sources: ListBlocksSource[]; blockCount: number }> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'list-blocks',
        request: { sources },
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: listOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const raw = fs.readFileSync(path.join(jobDir, 'blocks.json'), 'utf8');
      const parsed = JSON.parse(raw) as { sources?: ListBlocksSource[] };
      const list = Array.isArray(parsed.sources) ? parsed.sources : [];
      return { sources: list, blockCount: Number(result.blockCount || list.reduce((total, item) => total + (item.blocks?.length || 0), 0)) };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function scanTemplateFields(
    workspaceDir: string,
    input: string,
    scanOptions: { signal?: AbortSignal } = {},
  ): Promise<{ payload: Record<string, unknown>; templateText: string }> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'scan-template-fields',
        request: { input },
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: scanOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const payload = JSON.parse(fs.readFileSync(path.join(jobDir, 'template-field-candidates.json'), 'utf8')) as Record<string, unknown>;
      let templateText = '';
      try {
        templateText = fs.readFileSync(path.join(jobDir, 'template-text.txt'), 'utf8');
      } catch {
        templateText = '';
      }
      return { payload, templateText };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function readTemplateLayout(
    workspaceDir: string,
    input: string,
    layoutOptions: { signal?: AbortSignal } = {},
  ): Promise<TemplateLayoutFile> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'read-template-layout',
        request: { input },
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: layoutOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const parsed = JSON.parse(fs.readFileSync(path.join(jobDir, 'template-layout.json'), 'utf8')) as Partial<TemplateLayoutFile>;
      return {
        version: Number(parsed.version || 1),
        base_size: Number(parsed.base_size || 10),
        blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
      };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function fillTemplateFields(
    workspaceDir: string,
    request: Record<string, unknown>,
    fillOptions: { signal?: AbortSignal } = {},
  ): Promise<RunJobResult> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'fill-template-fields',
        request,
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: fillOptions.signal,
      });
      return result;
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function applyTemplateFields(
    workspaceDir: string,
    request: Record<string, unknown>,
    applyOptions: { signal?: AbortSignal } = {},
  ): Promise<RunJobResult & { previewText?: string }> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'apply-template-fields',
        request,
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: applyOptions.signal,
      });
      // 效果正文在任务目录清理前读出，供调用方落盘/排查。
      let previewText: string | undefined;
      try {
        previewText = fs.readFileSync(path.join(String(result.jobDir || ''), 'template-preview.txt'), 'utf8');
      } catch {
        previewText = undefined;
      }
      return previewText !== undefined ? { ...result, previewText } : result;
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function createRestrictedHtmlDocx(
    workspaceDir: string,
    html: string,
    exportFormat: Record<string, unknown> | null | undefined,
    docxOptions: CreateRestrictedHtmlDocxOptions = {},
  ): Promise<CreateRestrictedHtmlDocxResult> {
    assertAvailable();
    let staged: ReturnType<typeof stageReferencedAssets> = null;
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      staged = stageReferencedAssets(workspaceDir, html, docxOptions);
      const assetRoot = staged ? staged.assetRoot : (docxOptions.assetRoot || '');
      const pageConfig = (exportFormat && typeof exportFormat === 'object' ? (exportFormat as { page?: Record<string, unknown> }).page : undefined) || {};
      const chrome = await buildChromeAssets(workspaceDir, pageConfig);
      const wholeDocument = Boolean(docxOptions.wholeDocument);
      // 整本导出同时构建反方向装饰资产，供横纵混排分节匹配对应尺寸与页脚坐标。
      const altChrome = wholeDocument
        ? await buildChromeAssets(
          workspaceDir,
          { ...pageConfig, orientation: pageConfig.orientation === 'landscape' ? 'portrait' : 'landscape' },
          [chrome.header, chrome.footer],
        )
        : null;
      result = await (wholeDocument ? runnersFor(workspaceDir).main : runnersFor(workspaceDir).preview).runJob({
        action: 'render-restricted-html-docx',
        request: {
          html,
          whole_document: wholeDocument,
          export_format: exportFormat || {},
          asset_root: assetRoot,
          asset_types: staged?.assetTypes || {},
          chrome_assets: buildChromeAssetsPayload(chrome),
          ...(altChrome ? { alt_chrome_assets: buildChromeAssetsPayload(altChrome) } : {}),
          ...(docxOptions.businessTemplate ? { business_template: docxOptions.businessTemplate } : {}),
          ...(docxOptions.externalChapters?.length ? { external_chapters: docxOptions.externalChapters } : {}),
          ...(docxOptions.tocMeasure ? { toc_measure: true } : {}),
        },
        timeoutMs: docxOptions.timeoutMs ?? (wholeDocument ? WHOLE_DOCUMENT_TIMEOUT_MS : TEMPLATE_PREVIEW_TIMEOUT_MS),
        signal: docxOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const outputName = String(result.output || TEMPLATE_PREVIEW_FILE);
      const toc = (result.toc as Record<string, unknown> | null) || null;
      const tocOnlyName = toc && typeof toc.tocOnly === 'string' ? toc.tocOnly : '';
      return {
        bytes: fs.readFileSync(path.join(jobDir, outputName)),
        roles: Array.isArray(result.paragraphRoles) ? result.paragraphRoles : [],
        imageWarnings: Array.isArray(result.imageWarnings) ? result.imageWarnings : [],
        businessFieldIds: Array.isArray(result.businessFieldIds) ? result.businessFieldIds as string[] : [],
        businessWarnings: Array.isArray(result.businessWarnings) ? result.businessWarnings as string[] : [],
        pendingMarkCount: Number(result.pendingMarkCount || 0),
        toc,
        tocOnlyBytes: tocOnlyName ? fs.readFileSync(path.join(jobDir, tocOnlyName)) : null,
        pageRefs: (result.pageRefs as Record<string, unknown> | null) || null,
      };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      if (staged) await staged.cleanup();
      activeJobCount -= 1;
    }
  }

  async function fillTocPageNumbers(
    workspaceDir: string,
    bytes: Buffer,
    pageNumbers: Record<string, string> | null,
    pageRefs: Record<string, string> | null = null,
    fillOptions: { signal?: AbortSignal } = {},
  ): Promise<FillTocPageNumbersResult> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'fill-toc-page-numbers',
        request: {
          input: 'input.docx',
          output: 'output.docx',
          ...(pageNumbers ? { page_numbers: pageNumbers } : {}),
          ...(pageRefs ? { page_refs: pageRefs } : {}),
        },
        prepare: (jobDir) => { fs.writeFileSync(path.join(jobDir, 'input.docx'), bytes); },
        timeoutMs: FILL_TOC_TIMEOUT_MS,
        signal: fillOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const toc = result.toc as { missingCount?: number } | undefined;
      const refs = result.pageRefs as { missingCount?: number } | undefined;
      return {
        bytes: fs.readFileSync(path.join(jobDir, 'output.docx')),
        missingCount: Number(toc?.missingCount || 0),
        refMissingCount: Number(refs?.missingCount || 0),
      };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function createTemplateChapterDocx(
    workspaceDir: string,
    args: { input: string; startBlock: number; endBlock: number },
    chapterOptions: { signal?: AbortSignal } = {},
  ): Promise<Buffer> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).preview.runJob({
        action: 'slice-template-chapter',
        request: { input: args.input, start_block: args.startBlock, end_block: args.endBlock },
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: chapterOptions.signal,
      });
      return fs.readFileSync(path.join(String(result.jobDir || ''), 'chapter.docx'));
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function appendGeneratedChapters(
    workspaceDir: string,
    request: Record<string, unknown>,
    genOptions: { signal?: AbortSignal } = {},
  ): Promise<RunJobResult & { chapters: NonNullable<GeneratedChaptersFile['chapters']>; fields: NonNullable<GeneratedChaptersFile['fields']> }> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'append-generated-chapters',
        request,
        timeoutMs: GEN_CHARTS_TIMEOUT_MS,
        signal: genOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const parsed = JSON.parse(fs.readFileSync(path.join(jobDir, 'generated-chapters.json'), 'utf8')) as GeneratedChaptersFile;
      return { ...result, chapters: parsed.chapters || [], fields: parsed.fields || [] };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function insertBodyHtml(
    workspaceDir: string,
    request: { input: string; target_id: string; image_max_width_percent: number; html: string },
    insertOptions: { signal?: AbortSignal } = {},
  ): Promise<RunJobResult & { imageWarnings: unknown[] }> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action: 'insert-body-html',
        request,
        timeoutMs: TEMPLATE_PREVIEW_TIMEOUT_MS,
        signal: insertOptions.signal,
      });
      return { ...result, imageWarnings: Array.isArray(result.imageWarnings) ? result.imageWarnings : [] };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  async function runBlindCheckJob(
    workspaceDir: string,
    action: 'blind-check-inspect' | 'blind-check-fix' | 'blind-check-edit' | 'blind-check-dump',
    outputName: string,
    request: Record<string, unknown>,
    checkOptions: { signal?: AbortSignal } = {},
  ): Promise<BlindCheckJobResult> {
    assertAvailable();
    let result: RunJobResult | null = null;
    activeJobCount += 1;
    try {
      result = await runnersFor(workspaceDir).main.runJob({
        action,
        request,
        timeoutMs: BLIND_CHECK_TIMEOUT_MS,
        signal: checkOptions.signal,
      });
      const jobDir = String(result.jobDir || '');
      const report = JSON.parse(fs.readFileSync(path.join(jobDir, outputName), 'utf8')) as Record<string, unknown>;
      return { report, result };
    } finally {
      if (result) await removeDirQuietly(String(result.jobDir || ''));
      activeJobCount -= 1;
    }
  }

  function blindCheckInspect(workspaceDir: string, request: Record<string, unknown>, options: { signal?: AbortSignal } = {}): Promise<BlindCheckJobResult> {
    return runBlindCheckJob(workspaceDir, 'blind-check-inspect', 'blind-check-result.json', request, options);
  }

  function blindCheckFix(workspaceDir: string, request: Record<string, unknown>, options: { signal?: AbortSignal } = {}): Promise<BlindCheckJobResult> {
    return runBlindCheckJob(workspaceDir, 'blind-check-fix', 'blind-check-fix-result.json', request, options);
  }

  function blindCheckEdit(workspaceDir: string, request: Record<string, unknown>, options: { signal?: AbortSignal } = {}): Promise<BlindCheckJobResult> {
    return runBlindCheckJob(workspaceDir, 'blind-check-edit', 'blind-check-edit-result.json', request, options);
  }

  function blindCheckDump(workspaceDir: string, request: Record<string, unknown>, options: { signal?: AbortSignal } = {}): Promise<BlindCheckJobResult> {
    return runBlindCheckJob(workspaceDir, 'blind-check-dump', 'blind-check-dump.json', request, options);
  }

  function hasActiveJobs(workspaceDir?: string): boolean {
    if (workspaceDir) {
      const runners = runnersByWorkspace.get(path.resolve(workspaceDir));
      return Boolean(runners && (runners.main.isRunning() || runners.preview.isRunning()));
    }
    return activeJobCount > 0;
  }

  async function close(): Promise<void> {
    const all = [...runnersByWorkspace.values()];
    runnersByWorkspace.clear();
    await Promise.all(all.flatMap((runners) => [runners.main.close(), runners.preview.close()]));
  }

  return {
    executablePath,
    isAvailable,
    ping,
    runJob,
    hasActiveJobs,
    listBlocks,
    scanTemplateFields,
    readTemplateLayout,
    fillTemplateFields,
    applyTemplateFields,
    createRestrictedHtmlDocx,
    fillTocPageNumbers,
    createTemplateChapterDocx,
    appendGeneratedChapters,
    insertBodyHtml,
    blindCheckInspect,
    blindCheckFix,
    blindCheckEdit,
    blindCheckDump,
    close,
  };
}

// ---- 进程级单例 ----
let singleton: OpenXmlHelperService | null = null;

export function getOpenXmlHelperService(): OpenXmlHelperService {
  if (!singleton) singleton = createOpenXmlHelperService();
  return singleton;
}

/** 测试用：替换单例（传 null 恢复默认）。 */
export function setOpenXmlHelperServiceForTest(service: OpenXmlHelperService | null): void {
  singleton = service;
}

/** 临时目录名随机后缀工具（供测试断言/调试）。 */
export function randomSuffix(): string {
  return randomBytes(4).toString('hex');
}

/** 计算文本指纹（调试/日志用）。 */
export function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}
