// 暗标合规检查与自动修复的 Web 服务：调用 OpenXmlHelper 的 blind-check-inspect / blind-check-fix。
// 程序检查与修复均为同步 HTTP 调用；修复前先用 Chromium Canvas 做彩色图片抽样与转灰度。
import fs from 'node:fs/promises';
import path from 'node:path';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../openxml/service';
import type { AgentService } from '../agent/types';
import { collectImageColorFacts, writeGrayscaleCopy } from './imageColor';
import { mapFixReport, mapReport, summaryOfGroups } from './report';
import { normalizeFixRules } from './presets';
import { runBlindCheckReviewAgent } from './reviewAgent';
import {
  fixedOutputRelativePath,
  loadState,
  prepareInput,
  resolveWorkspacePath,
  saveFixResult,
  saveReview,
  saveResult,
  type BlindCheckWebState,
} from './store';
import type { BlindCheckFixResultState, BlindCheckResultState } from './types';

export interface BlindCheckServiceDeps {
  openXml?: Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump'>;
  agentService?: AgentService;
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
): Promise<BlindCheckWebState> {
  const input = await prepareInput(projectId);
  const service = deps.openXml || getOpenXmlHelperService();
  assertHelper(service);
  try {
    const imageFacts = await imageFactsFor(input, input.sourcePath);
    const { report } = await service.blindCheckInspect(input.workspaceDir, {
      source: input.source,
      profile: input.profile,
      sensitive_words: input.sensitiveWords,
      image_facts: imageFacts,
    });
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
    return loadState(projectId);
  } catch (error) {
    const result: BlindCheckResultState = {
      status: 'error',
      inputSignature: input.signature,
      presetName: input.presetName,
      summary: null,
      stats: null,
      ruleErrors: [],
      error: errorMessage(error, '暗标合规检查失败'),
      updatedAt: now(),
      groups: [],
    };
    await saveResult(projectId, result);
    await saveReview(projectId, { status: 'idle' });
    return loadState(projectId);
  }
}

/** AI 复核：程序检查成功后，把标书 dump、程序检查结果与预设交给 Agent 复核并合并最终问题清单。 */
export async function runBlindCheckAiReview(
  projectId: number,
  options: { projectName?: string; deps?: BlindCheckServiceDeps } = {},
): Promise<BlindCheckWebState> {
  const input = await prepareInput(projectId);
  const state = await loadState(projectId);
  if (state.result.status !== 'success' || state.result.inputSignature !== input.signature) {
    throw new Error('请先完成当前文件和格式预设的检查，再进行 AI 复核');
  }
  const service = options.deps?.openXml || getOpenXmlHelperService();
  assertHelper(service);
  const agentService = options.deps?.agentService;
  if (!agentService?.runTask) throw new Error('AI Agent 服务未初始化，无法运行复核');
  const tenderNameFallback = input.preset.source?.tenderName || input.fileName;
  let tenderText = '';
  try {
    const { report: dumpReport } = await service.blindCheckDump(input.workspaceDir, {
      source: input.source,
      profile: input.profile,
      sensitive_words: input.sensitiveWords,
      image_facts: [],
      heading_fallback: true,
    });
    const dump = (dumpReport || {}) as unknown as { text?: string; images?: Array<{ id?: string; part?: string }> };
    try {
      tenderText = await fs.readFile(path.join(input.workspaceDir, 'technical-plan', 'tender.md'), 'utf8');
    } catch {
      tenderText = '';
    }
    const pageCount = await readDocumentPageCount(input.sourcePath);
    const result = await runBlindCheckReviewAgent({
      groups: state.result.groups,
      dump: { text: String(dump.text || ''), images: dump.images },
      preset: input.preset,
      tenderText,
      tenderName: tenderNameFallback,
      projectName: options.projectName,
      pageCount,
      agentService,
    });
    await saveReview(projectId, {
      status: 'success',
      inputSignature: input.signature,
      tenderName: tenderNameFallback,
      review: result.review,
      error: null,
      updatedAt: now(),
    });
    return loadState(projectId);
  } catch (error) {
    await saveReview(projectId, {
      status: 'error',
      inputSignature: input.signature,
      tenderName: tenderNameFallback,
      review: null,
      error: errorMessage(error, 'AI 复核失败'),
      updatedAt: now(),
    });
    return loadState(projectId);
  }
}

/** 自动修复：只修复当前文件、当前预设下已成功检查的结果；输出副本到工作区，原文件不改动。 */
export async function runBlindCheckFix(
  projectId: number,
  options: { fixRules?: unknown; deps?: BlindCheckServiceDeps } = {},
): Promise<BlindCheckWebState> {
  const input = await prepareInput(projectId);
  const state = await loadState(projectId);
  if (state.result.status !== 'success' || state.result.inputSignature !== input.signature) {
    throw new Error('请先完成当前文件和格式预设的检查，再进行修复');
  }
  const service = options.deps?.openXml || getOpenXmlHelperService();
  assertHelper(service);
  const fixRules = normalizeFixRules(options.fixRules !== undefined ? options.fixRules : state.fixRules);
  if (!fixRules.length) throw new Error('请至少选择一项修复内容');

  const outputRel = fixedOutputRelativePath(input.file.id);
  const outputPath = resolveWorkspacePath(projectId, outputRel);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const grayRel = `${outputRel.replace(/\.docx$/i, '')}.gray.docx`;
  const grayPath = resolveWorkspacePath(projectId, grayRel);
  try {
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
    const { report } = await service.blindCheckFix(input.workspaceDir, {
      source: fixSource,
      output: outputRel,
      profile: input.profile,
      sensitive_words: input.sensitiveWords,
      image_facts: facts,
      fix_rules: fixRules,
    });
    const mapped = mapFixReport(report);
    if (grayCount > 0) {
      // 彩色图片转灰度在助手外完成，助手不会统计 image.color；大小仍按原文件计。
      mapped.fixes = { ...(mapped.fixes || {}), 'image.color': grayCount };
      mapped.sourceBytes = (await fs.stat(input.sourcePath)).size;
    }
    const beforeSummary = summaryOfGroups(state.result.groups, new Set(fixRules));
    const fixResult: BlindCheckFixResultState = {
      status: 'success',
      inputSignature: input.signature,
      fixRules,
      outputPath: outputRel,
      sourceBytes: mapped.sourceBytes,
      outputBytes: mapped.outputBytes,
      fixes: mapped.fixes,
      notes: mapped.notes,
      validation: mapped.validation,
      beforeSummary,
      afterSummary: mapped.afterSummary ?? null,
      afterStats: mapped.afterStats ?? null,
      error: null,
      updatedAt: now(),
      groups: mapped.groups || [],
    };
    await saveFixResult(projectId, fixResult);
    return loadState(projectId);
  } catch (error) {
    const fixResult: BlindCheckFixResultState = {
      status: 'error',
      inputSignature: input.signature,
      fixRules,
      outputPath: outputRel,
      error: errorMessage(error, '暗标自动修复失败，原文件未改动'),
      updatedAt: now(),
      groups: [],
    };
    await saveFixResult(projectId, fixResult);
    return loadState(projectId);
  } finally {
    await fs.rm(grayPath, { force: true }).catch(() => undefined);
  }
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
