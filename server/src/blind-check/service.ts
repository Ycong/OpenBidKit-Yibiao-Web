// 暗标合规检查与自动修复的 Web 服务：调用 OpenXmlHelper 的 blind-check-inspect / blind-check-fix。
// 程序检查与修复均为同步 HTTP 调用；修复前先用 Chromium Canvas 做彩色图片抽样与转灰度。
import fs from 'node:fs/promises';
import path from 'node:path';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../openxml/service';
import type { AgentService } from '../agent/types';
import { collectImageColorFacts, writeGrayscaleCopy } from './imageColor';
import type { BlindCheckImageChatRequest } from './imageInspect';
import { mapFixReport, mapReport } from './report';
import { FIX_RULE_IDS, normalizeFixRules } from './presets';
import {
  buildFixItems,
  buildIssueList,
  fixScope,
  issueSummary,
  newProblemGroups,
  pendingSummary,
  reviewForResult,
} from './review';
import { runBlindCheckReviewAgent } from './reviewAgent';
import { runBlindCheckFixAgent } from './fixAgent';
import { runBlindCheckTask, type RunBlindCheckTaskOptions } from './taskProgress';
import {
  fixedOutputRelativePath,
  loadState,
  prepareInput,
  readPresetTender,
  resolveWorkspacePath,
  saveFixResult,
  saveReview,
  saveResult,
  saveUiState,
  type BlindCheckWebState,
} from './store';
import type {
  BlindCheckDisposition,
  BlindCheckDispositionClause,
  BlindCheckDispositionItem,
  BlindCheckDumpImage,
  BlindCheckFixAgent,
  BlindCheckFixEdit,
  BlindCheckFixResultState,
  BlindCheckResultState,
  BlindCheckTaskState,
} from './types';

export interface BlindCheckServiceDeps {
  openXml?: Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'>;
  agentService?: AgentService;
  /** 多模态图片查看工具使用的文本模型调用，由路由按项目 owner 配置注入。 */
  aiChat?: (request: BlindCheckImageChatRequest) => Promise<string>;
}

function now(): string {
  return new Date().toISOString();
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function assertHelper(service: Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath'>): void {
  if (!service.isAvailable()) {
    throw new Error(`未找到 Open XML 助手，无法执行暗标检查：${service.executablePath}`);
  }
}

/** 取消后立即在阶段边界抛出，避免继续执行后续程序修复/AI 调用。 */
function throwIfCancelled(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error('任务已取消') as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  throw error;
}

/** 为图片查看 AI 调用包装取消检查（文本 AI 请求本身不支持外部 AbortSignal）。 */
function withCancelCheck(signal: AbortSignal, run: () => Promise<string>): Promise<string> {
  if (signal.aborted) {
    const error = new Error('任务已取消') as Error & { code?: string };
    error.code = 'TASK_CANCELLED';
    return Promise.reject(error);
  }
  return run().then((value) => {
    throwIfCancelled(signal);
    return value;
  });
}

async function readDocumentPageCount(filePath: string): Promise<number | null> {
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const AdmZip = require('adm-zip') as new (input?: Buffer) => { getEntry(name: string): { getData(): Buffer } | null };
    const bytes = await fs.readFile(filePath);
    const xml = new AdmZip(bytes).getEntry('docProps/app.xml')?.getData().toString('utf8') || '';
    const pages = Number(xml.match(/<(?:[\w.-]+:)?Pages>(\d+)<\/(?:[\w.-]+:)?Pages>/)?.[1]);
    return Number.isFinite(pages) && pages > 0 ? pages : null;
  } catch {
    return null;
  }
}

async function imageFactsFor(input: Awaited<ReturnType<typeof prepareInput>>, sourcePath: string): Promise<Array<{ part: string; color: boolean; color_ratio: number }>> {
  if (!input.profile.image.check_color) return [];
  const bytes = await fs.readFile(sourcePath);
  return collectImageColorFacts(bytes);
}

/** 程序检查：检查当前文件与预设；失败时把错误写入 result 并返回状态，前置条件错误（无文件等）抛出。 */
export async function runBlindCheckInspection(
  projectId: number,
  deps: BlindCheckServiceDeps = {},
  taskOptions: RunBlindCheckTaskOptions = {},
): Promise<BlindCheckWebState> {
  return runBlindCheckTask(projectId, 'checkTask', '开始程序检查。', async (task) => {
    const input = await prepareInput(projectId);
    const service = deps.openXml || getOpenXmlHelperService();
    assertHelper(service);
    try {
      await task.update(15, '正在收集文档图片信息。');
      throwIfCancelled(task.signal);
      const imageFacts = await imageFactsFor(input, input.sourcePath);
      await task.update(40, '正在按预设检查文档格式。');
      throwIfCancelled(task.signal);
      const { report } = await service.blindCheckInspect(input.workspaceDir, {
        source: input.source,
        profile: input.profile,
        sensitive_words: input.sensitiveWords,
        image_facts: imageFacts,
      }, { signal: task.signal });
      await task.update(85, '正在整理检查结果。');
      const mapped = mapReport(report);
      const result: BlindCheckResultState = {
        status: 'success',
        inputSignature: input.signature,
        presetName: input.presetName,
        summary: mapped.summary,
        stats: mapped.stats,
        ruleErrors: mapped.ruleErrors,
        error: null,
        updatedAt: now(),
        groups: mapped.groups,
      };
      await saveResult(projectId, result);
      await saveReview(projectId, { status: 'idle' });
      await task.success('程序检查完成。');
      return loadState(projectId);
    } catch (error) {
      const message = errorMessage(error, '暗标合规检查失败');
      await task.fail(message, '程序检查失败。');
      const result: BlindCheckResultState = {
        status: 'error',
        inputSignature: input.signature,
        presetName: input.presetName,
        summary: null,
        stats: null,
        ruleErrors: [],
        error: message,
        updatedAt: now(),
        groups: [],
      };
      await saveResult(projectId, result);
      await saveReview(projectId, { status: 'idle' });
      return loadState(projectId);
    }
  }, taskOptions);
}

/** AI 复核：程序检查成功后，把标书 dump、程序检查结果与预设交给 Agent 复核并合并最终问题清单。 */
export async function runBlindCheckAiReview(
  projectId: number,
  options: { projectName?: string; deps?: BlindCheckServiceDeps; onTaskStart?: (task: BlindCheckTaskState) => void } = {},
): Promise<BlindCheckWebState> {
  return runBlindCheckTask(projectId, 'reviewTask', '开始 AI 复核。', async (task) => {
    const input = await prepareInput(projectId);
    const state = await loadState(projectId);
    if (state.result.status !== 'success' || state.result.inputSignature !== input.signature) {
      throw new Error('请先完成当前文件和格式预设的检查，再进行 AI 复核');
    }
    const service = options.deps?.openXml || getOpenXmlHelperService();
    assertHelper(service);
    const agentService = options.deps?.agentService;
    if (!agentService?.runTask) throw new Error('AI Agent 服务未初始化，无法运行复核');
    let tenderNameFallback = input.preset.source?.tenderName || input.fileName;
    let tenderText = '';
    try {
      await task.update(10, '正在导出标书正文与图片清单。');
      throwIfCancelled(task.signal);
      const { report: dumpReport } = await service.blindCheckDump(input.workspaceDir, {
        source: input.source,
        profile: input.profile,
        sensitive_words: input.sensitiveWords,
        image_facts: [],
        heading_fallback: true,
      }, { signal: task.signal });
      const dump = (dumpReport || {}) as unknown as { text?: string; images?: BlindCheckDumpImage[] };
      await task.update(25, '正在读取招标文件与格式预设。');
      const tender = await tenderForReview(projectId, input);
      tenderText = tender.content;
      tenderNameFallback = tender.fileName;
      const pageCount = await readDocumentPageCount(input.sourcePath);
      await task.update(35, '正在调用 AI 复核标书内容。');
      throwIfCancelled(task.signal);
      const aiChat = options.deps?.aiChat
        ? (request: BlindCheckImageChatRequest) => withCancelCheck(task.signal, () => options.deps!.aiChat!(request))
        : undefined;
      const result = await runBlindCheckReviewAgent({
        groups: state.result.groups,
        dump: { text: String(dump.text || ''), images: dump.images },
        preset: input.preset,
        tenderText,
        tenderName: tenderNameFallback,
        projectName: options.projectName,
        pageCount,
        docxPath: input.sourcePath,
        inspectImageChat: aiChat,
        agentService,
        signal: task.signal,
        onActivity: (message) => task.log(message),
      });
      await task.update(90, '正在整理复核结论。');
      await saveReview(projectId, {
        status: 'success',
        inputSignature: input.signature,
        tenderName: tenderNameFallback,
        review: result.review,
        images: Array.isArray(dump.images) ? dump.images : [],
        error: null,
        updatedAt: now(),
      });
      await task.success('AI 复核完成。');
      return loadState(projectId);
    } catch (error) {
      const message = errorMessage(error, 'AI 复核失败');
      await task.fail(message, 'AI 复核失败。');
      await saveReview(projectId, {
        status: 'error',
        inputSignature: input.signature,
        tenderName: tenderNameFallback,
        review: null,
        error: message,
        updatedAt: now(),
      });
      return loadState(projectId);
    }
  }, { onStart: options.onTaskStart });
}

/** 读取当前项目的招标文件正文（缺失时返回空字符串）。 */
async function readTenderText(workspaceDir: string): Promise<string> {
  try {
    return await fs.readFile(path.join(workspaceDir, 'technical-plan', 'tender.md'), 'utf8');
  } catch {
    return '';
  }
}

/** 优先使用 AI 提取预设时保存的招标正文，旧预设/手工预设回退到技术方案中的招标文件。 */
async function tenderForReview(
  projectId: number,
  input: { preset: { id: string; source?: { tenderName?: string } }; fileName: string; workspaceDir: string },
): Promise<{ content: string; fileName: string }> {
  const presetTender = await readPresetTender(projectId, input.preset.id);
  if (presetTender) return { content: presetTender.content, fileName: presetTender.fileName };
  return {
    content: await readTenderText(input.workspaceDir),
    fileName: input.preset.source?.tenderName || input.fileName,
  };
}

/** 自动修复：程序修复后可继续 AI 文字级修复；输出副本到工作区，原文件不改动。 */
export async function runBlindCheckFix(
  projectId: number,
  options: { fixRules?: unknown; ai?: boolean; deps?: BlindCheckServiceDeps; onTaskStart?: (task: BlindCheckTaskState) => void } = {},
): Promise<BlindCheckWebState> {
  return runBlindCheckTask(projectId, 'fixTask', '开始自动修复。', async (task) => {
    const input = await prepareInput(projectId);
    const state = await loadState(projectId);
    if (state.result.status !== 'success' || state.result.inputSignature !== input.signature) {
      throw new Error('请先完成当前文件和格式预设的检查，再进行修复');
    }
    const service = options.deps?.openXml || getOpenXmlHelperService();
    assertHelper(service);
    const ai = options.ai === true;
    if (options.ai !== undefined) await saveUiState(projectId, { fixAiEnabled: ai });
    const fixRules = normalizeFixRules(options.fixRules !== undefined ? options.fixRules : state.fixRules);
    if (!fixRules.length && !ai) throw new Error('请至少选择一项修复内容');
    const checkReview = reviewForResult(state.result, state.review);
    if (ai && !checkReview) throw new Error('请先完成当前文件和格式预设的 AI 复核，再进行 AI 修复');

  const fixableRules = new Set(FIX_RULE_IDS);
  const scope = fixScope(buildIssueList(state.result.groups, checkReview), { fixRules, fixableRules, ai });
  const beforeSummary = issueSummary(scope);
  const outputRel = fixedOutputRelativePath(input.file.id);
  const outputPath = resolveWorkspacePath(projectId, outputRel);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const grayRel = `${outputRel.replace(/\.docx$/i, '')}.gray.docx`;
  const grayPath = resolveWorkspacePath(projectId, grayRel);

  let agent: BlindCheckFixAgent | null = null;
  const edits: BlindCheckFixEdit[] = [];
  let dispositions = new Map<string, BlindCheckDispositionItem>();
  let refreshedClauses: BlindCheckDispositionClause[] = [];
  let disposition: BlindCheckDisposition | null = null;
  let reviewImages: BlindCheckDumpImage[] = state.review?.images || [];
  let finalDump: { text: string; images?: BlindCheckDumpImage[] } | undefined;

  try {
    await task.update(10, '正在准备修复材料。');
    throwIfCancelled(task.signal);
    let facts = await imageFactsFor(input, input.sourcePath);
    const colorParts = fixRules.includes('image.color') ? facts.filter((fact) => fact.color).map((fact) => fact.part) : [];
    let fixSource = input.source;
    let grayCount = 0;
    if (colorParts.length) {
      const sourceBytes = await fs.readFile(input.sourcePath);
      const gray = await writeGrayscaleCopy(sourceBytes, colorParts);
      if (gray.converted.length) {
        await fs.writeFile(grayPath, gray.bytes);
        fixSource = grayRel;
        grayCount = gray.converted.length;
        const converted = new Set(gray.converted);
        facts = facts.map((fact) => (converted.has(fact.part) ? { ...fact, color: false, color_ratio: 0 } : fact));
      }
    }

    let mapped: Partial<BlindCheckFixResultState>;
    if (fixRules.length > 0) {
      await task.update(25, '正在执行程序修复。');
      throwIfCancelled(task.signal);
      const { report } = await service.blindCheckFix(input.workspaceDir, {
        source: fixSource,
        output: outputRel,
        profile: input.profile,
        sensitive_words: input.sensitiveWords,
        image_facts: facts,
        fix_rules: fixRules,
      }, { signal: task.signal });
      mapped = mapFixReport(report);
      if (grayCount > 0) {
        // 彩色图片转灰度在助手外完成，助手不会统计 image.color；大小仍按原文件计。
        mapped.fixes = { ...(mapped.fixes || {}), 'image.color': grayCount };
        mapped.sourceBytes = (await fs.stat(input.sourcePath)).size;
      }
    } else {
      // 未勾选程序修复项但选了 AI 修复：复制原文件作为修复副本，再从副本复查。
      await fs.copyFile(input.sourcePath, outputPath);
      const { report } = await service.blindCheckInspect(input.workspaceDir, {
        source: outputRel,
        profile: input.profile,
        sensitive_words: input.sensitiveWords,
        image_facts: facts,
        heading_fallback: true,
      });
      const after = mapReport(report);
      mapped = {
        headingFallback: true,
        sourceBytes: (await fs.stat(input.sourcePath)).size,
        outputBytes: (await fs.stat(outputPath)).size,
        fixes: {},
        notes: [],
        validation: { checked: false, skippedReason: '没有勾选程序修复项', originalErrors: 0, fixedErrors: 0 },
        afterSummary: after.summary,
        afterStats: after.stats,
        groups: after.groups,
      };
    }
    await task.update(45, ai ? '程序修复阶段完成，正在准备 AI 修复。' : '程序修复完成，正在复查修复副本。');
    throwIfCancelled(task.signal);

    let finalGroups = mapped.groups || [];
    let finalStats = mapped.afterStats || null;
    const headingFallback = mapped.headingFallback !== false;
    let unavailable = '';
    const inspectFinal = async () => mapReport((await service.blindCheckInspect(input.workspaceDir, {
      source: outputRel,
      profile: input.profile,
      sensitive_words: input.sensitiveWords,
      image_facts: facts,
      heading_fallback: headingFallback,
    }, { signal: task.signal })).report);
    const dumpFinal = async () => {
      const { report } = await service.blindCheckDump(input.workspaceDir, {
        source: outputRel,
        profile: input.profile,
        sensitive_words: input.sensitiveWords,
        image_facts: [],
        heading_fallback: headingFallback,
      }, { signal: task.signal });
      return {
        text: String(report.text || ''),
        images: Array.isArray(report.images) ? report.images as BlindCheckDumpImage[] : [],
      };
    };

    if (ai && checkReview) {
      const agentService = options.deps?.agentService;
      if (!agentService?.runTask) {
        unavailable = 'AI Agent 服务未初始化';
        agent = { status: 'error', error: unavailable, edits: [] };
      } else {
        try {
          await task.update(55, '正在导出修复副本供 AI 核对。');
          throwIfCancelled(task.signal);
          const { report: dumpReport } = await service.blindCheckDump(input.workspaceDir, {
            source: outputRel,
            profile: input.profile,
            sensitive_words: input.sensitiveWords,
            image_facts: [],
            heading_fallback: headingFallback,
          }, { signal: task.signal });
          const fixedDump = {
            text: String(dumpReport.text || ''),
            images: Array.isArray(dumpReport.images) ? dumpReport.images as BlindCheckDumpImage[] : [],
          };
          if (!reviewImages.length) reviewImages = fixedDump.images || [];
          await task.update(60, '正在调用 AI 修复标书文字。');
          throwIfCancelled(task.signal);
          const aiChat = options.deps?.aiChat
            ? (request: BlindCheckImageChatRequest) => withCancelCheck(task.signal, () => options.deps!.aiChat!(request))
            : undefined;
          const agentResult = await runBlindCheckFixAgent({
            projectWorkspaceDir: input.workspaceDir,
            sourceRel: input.source,
            outputRel,
            fixedDocxPath: path.join(input.workspaceDir, outputRel),
            inspectImageChat: aiChat,
            profile: input.profile,
            preset: input.preset,
            sensitiveWords: input.sensitiveWords,
            headingFallback,
            imageFacts: facts,
            checkGroups: state.result.groups,
            review: checkReview,
            afterGroups: mapped.groups || [],
            fixRules,
            fixableRules,
            fixedDump,
            reviewImages,
            tenderText: (await tenderForReview(projectId, input)).content,
            openXml: service,
            agentService,
            signal: task.signal,
            onActivity: (message) => task.log(message),
          });
          edits.push(...agentResult.edits);
          if (agentResult.skipped) {
            agent = { status: 'skipped', reason: agentResult.reason };
            unavailable = agentResult.reason || '';
            finalDump = fixedDump;
          } else if (agentResult.error) {
            unavailable = agentResult.error;
            agent = { status: 'error', error: unavailable, edits: agentResult.edits };
            try {
              const final = await inspectFinal();
              finalGroups = final.groups;
              finalStats = final.stats || null;
              finalDump = await dumpFinal();
            } catch {
              finalDump = fixedDump;
            }
          } else {
            agent = {
              status: 'success',
              summary: agentResult.disposition?.summary || '',
              edits: agentResult.edits,
            };
            disposition = agentResult.disposition || null;
            dispositions = new Map((agentResult.disposition?.items || []).map((item) => [item.id, item]));
            refreshedClauses = agentResult.disposition?.clauses || [];
            finalGroups = agentResult.finalReport?.groups || finalGroups;
            finalStats = agentResult.finalReport?.stats || finalStats;
            finalDump = agentResult.finalDump || fixedDump;
          }
        } catch (error) {
          if (task.signal.aborted) throw error;
          unavailable = errorMessage(error, 'AI 修复失败');
          agent = { status: 'error', error: unavailable, edits: [] };
          try {
            const final = await inspectFinal();
            finalGroups = final.groups;
            finalStats = final.stats || null;
            finalDump = await dumpFinal();
          } catch {
            /* 对账材料也读不到时，保留程序修复结果，AI 问题按待人工处理。 */
          }
        }
      }
    }
    await task.update(90, '正在对账修复结果并保存修复副本。');
    throwIfCancelled(task.signal);

    let dispositionPath: string | undefined;
    if (disposition) {
      dispositionPath = outputRel.replace(/\.docx$/i, '.disposition.json');
      const filePath = resolveWorkspacePath(projectId, dispositionPath);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(disposition, null, 2), 'utf8');
    }
    if (state.review?.review && refreshedClauses.length > 0) {
      const changed = new Map(refreshedClauses.map((clause) => [clause.id, clause]));
      await saveReview(projectId, {
        ...state.review,
        review: {
          ...state.review.review,
          clauses: state.review.review.clauses.map((clause) => {
            const next = changed.get(clause.id);
            return next ? { ...clause, status: next.status, explanation: next.explanation } : clause;
          }),
        },
      });
    }
    const newGroups = newProblemGroups(state.result.groups, finalGroups);
    const items = buildFixItems({
      scope,
      checkGroups: state.result.groups,
      review: checkReview,
      finalGroups,
      newGroups,
      dispositions,
      edits,
      refreshedClauses,
      unavailable: ai ? unavailable : '',
      finalDumpText: finalDump?.text,
      reviewImages,
      finalImages: finalDump?.images,
    });
    const afterSummary = pendingSummary(items);
    const fixResult: BlindCheckFixResultState = {
      status: 'success',
      inputSignature: input.signature,
      fixRules,
      outputPath: outputRel,
      headingFallback,
      sourceBytes: mapped.sourceBytes || (await fs.stat(input.sourcePath)).size,
      outputBytes: (await fs.stat(outputPath)).size,
      fixes: mapped.fixes || {},
      notes: mapped.notes || [],
      validation: mapped.validation,
      beforeSummary,
      afterSummary,
      afterStats: finalStats,
      error: null,
      updatedAt: now(),
      groups: finalGroups,
      items,
      agent,
      disposition,
      dispositionPath,
    };
    await saveFixResult(projectId, fixResult);
    await task.success('自动修复完成。');
    return loadState(projectId);
  } catch (error) {
    const message = errorMessage(error, '暗标自动修复失败，原文件未改动');
    await task.fail(message, '暗标自动修复失败。');
    const fixResult: BlindCheckFixResultState = {
      status: 'error',
      inputSignature: input.signature,
      fixRules,
      outputPath: outputRel,
      error: message,
      updatedAt: now(),
      groups: [],
    };
    await saveFixResult(projectId, fixResult);
    return loadState(projectId);
  } finally {
    await fs.rm(grayPath, { force: true }).catch(() => undefined);
    }
  }, { onStart: options.onTaskStart });
}

/** 读取当前可下载的修复副本（仅当修复成功且检查条件未变化）。 */
export async function readFixedDocument(projectId: number): Promise<{ buffer: Buffer; fileName: string }> {
  const input = await prepareInput(projectId);
  const state = await loadState(projectId);
  const fixResult = state.fixResult;
  if (fixResult.status !== 'success' || fixResult.inputSignature !== input.signature || !fixResult.outputPath) {
    throw new Error('当前没有可下载的修复副本，请先完成自动修复');
  }
  const buffer = await fs.readFile(resolveWorkspacePath(projectId, fixResult.outputPath)).catch(() => null);
  if (!buffer) throw new Error('修复副本不存在，请重新修复');
  const stem = path.basename(input.fileName, path.extname(input.fileName)) || '标书';
  return { buffer, fileName: `${stem}_已修复.docx` };
}

export { fixedOutputRelativePath };
