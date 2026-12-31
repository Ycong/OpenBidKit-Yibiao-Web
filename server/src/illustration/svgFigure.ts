// SVG 配图生成与自修复闭环（移植自桌面 contentGenerationImageTools.generateAndRepairCodingImage 的 svg 分支）。
// 文本模型生成源码 → 按子引擎提取与渲染 → 失败或提取异常时带错误回炉，最多修复 SOURCE_MAX_REPAIRS 次 → 落盘为生成图资产。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from 'image-size';
import { saveGeneratedImage, type SavedAsset } from './assets';
import { renderInfographicToPng } from './infographic';
import { renderIsoScriptToPng } from './iso';
import { compressGeneratedImage, renderHtmlFrameToPng, renderSvgFrameToPng, type FrameSize } from './render';
import {
  buildHtmlFrameUserPrompt,
  buildHtmlSourceSystemPrompt,
  buildImageFrameUserPrompt,
  buildImageSourceSystemPrompt,
  extractAiSource,
  HTML_SOURCE_EXTENSION,
  isSvgMode,
  SOURCE_MAX_REPAIRS,
  SVG_MODE_EXTENSIONS,
  type SvgMode,
} from './sources';

export interface SvgFigureRequest {
  svgMode: SvgMode;
  frameSize: FrameSize;
  prompt: string;
  caption?: string;
}

export interface SvgFigureGeneration {
  asset: SavedAsset;
  width: number;
  height: number;
  svgMode: SvgMode;
  frameSize: FrameSize;
  /** 实际调用模型的次数（1 = 一次成功） */
  attempts: number;
  sourcePath: string;
}

export interface SvgFigureDeps {
  chat: (request: { messages: Array<{ role: string; content: string }>; temperature?: number; logTitle?: string }) => Promise<string>;
  workspaceDir: string;
  logTitlePrefix?: string;
  appendix?: string;
  monochrome?: boolean;
  signal?: AbortSignal;
}

/** 按子引擎路由到对应渲染实现。 */
export async function renderSvgSourceByMode(
  svgMode: SvgMode,
  source: string,
  frameSize: FrameSize,
  options: { monochrome?: boolean } = {},
): Promise<Buffer> {
  if (svgMode === 'infographic') return renderInfographicToPng(source, { frameSize, monochrome: options.monochrome === true });
  if (svgMode === 'anatomy') return renderIsoScriptToPng(source, { frameSize });
  return renderSvgFrameToPng(source, frameSize);
}

function saveSourceFile(workspaceDir: string, source: string, ext: string): string {
  const dir = path.join(workspaceDir, 'generated-sources');
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, source, 'utf8');
  return filePath;
}

function pngDimensions(png: Buffer): { width: number; height: number } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = imageSize(png as any) as { width?: number; height?: number };
  return { width: result.width || 0, height: result.height || 0 };
}

/** 生成图落盘前统一压缩（≤1920×2880 JPEG），返回资产与最终像素尺寸。 */
export async function saveCompressedGeneratedImage(workspaceDir: string, buffer: Buffer, extension: string): Promise<{ asset: SavedAsset; width: number; height: number }> {
  const compressed = await compressGeneratedImage(buffer, extension);
  const asset = saveGeneratedImage(workspaceDir, compressed.buffer, compressed.extension);
  if (compressed.width && compressed.height) {
    return { asset, width: compressed.width, height: compressed.height };
  }
  const size = pngDimensions(compressed.buffer);
  return { asset, width: size.width, height: size.height };
}

/**
 * 生成一张 SVG 配图：文本模型出源码 → 提取 → 渲染 → 成功则保存为生成图资产。
 * 提取失败 / 渲染报错都会把错误回给模型修复，最多 SOURCE_MAX_REPAIRS 次；全部失败抛错。
 */
export async function generateSvgFigure(request: SvgFigureRequest, deps: SvgFigureDeps): Promise<SvgFigureGeneration> {
  const { svgMode, frameSize } = request;
  if (!isSvgMode(svgMode)) throw new Error(`不支持的 SVG 子引擎：${String(svgMode)}`);
  const prompt = String(request.prompt || '').trim();
  if (!prompt) throw new Error('配图内容要求不能为空');
  const systemPrompt = buildImageSourceSystemPrompt(svgMode, deps.appendix || '');
  const userPrompt = buildImageFrameUserPrompt(svgMode, frameSize, prompt);
  const baseMessages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
  const logTitleBase = `${deps.logTitlePrefix || '正文配图源码'}-${svgMode}`;
  let messages = baseMessages;
  let lastError = '';

  for (let attempt = 0; attempt <= SOURCE_MAX_REPAIRS; attempt += 1) {
    if (deps.signal?.aborted) throw new Error('配图生成已取消');
    const response = await deps.chat({
      messages,
      temperature: 0.3,
      logTitle: `${logTitleBase}${attempt ? `-修复${attempt}` : ''}`,
    });

    let source: string;
    try {
      source = extractAiSource(response, svgMode);
    } catch (extractError) {
      lastError = (extractError as Error).message;
      if (attempt < SOURCE_MAX_REPAIRS) {
        messages = [
          ...baseMessages,
          { role: 'assistant', content: response },
          { role: 'user', content: `上一版输出未能提取有效源码：${lastError}\n请在上一版内容基础上修正格式与完整性问题，只返回完整的纯源码，不要输出 Markdown 代码围栏或任何解释文字。` },
        ];
      }
      continue;
    }

    const sourcePath = saveSourceFile(deps.workspaceDir, source, SVG_MODE_EXTENSIONS[svgMode]);
    let png: Buffer;
    try {
      png = await renderSvgSourceByMode(svgMode, source, frameSize, { monochrome: deps.monochrome === true });
    } catch (renderError) {
      lastError = (renderError as Error).message;
      if (attempt < SOURCE_MAX_REPAIRS) {
        messages = [
          ...baseMessages,
          { role: 'assistant', content: source },
          { role: 'user', content: `上一版源码本地转图渲染失败：${lastError}\n请在上一版源码基础上修正该报错，保持原有准确内容与画框尺寸不变，只返回修正后的完整源码，不要输出 Markdown 代码围栏或解释。` },
        ];
      }
      continue;
    }

    const saved = await saveCompressedGeneratedImage(deps.workspaceDir, png, 'png');
    return { asset: saved.asset, width: saved.width, height: saved.height, svgMode, frameSize, attempts: attempt + 1, sourcePath };
  }

  throw new Error(`配图生成失败（已自动修复 ${SOURCE_MAX_REPAIRS} 次）：${lastError || '未知错误'}`);
}

export interface HtmlFigureRequest {
  frameSize: FrameSize;
  prompt: string;
  caption?: string;
}

export interface HtmlFigureGeneration {
  asset: SavedAsset;
  width: number;
  height: number;
  frameSize: FrameSize;
  attempts: number;
  sourcePath: string;
  /** 最终采纳版本的版面检查问题（为空表示通过质检） */
  layoutIssues: string[];
}

export interface HtmlFigureDeps {
  chat: (request: { messages: Array<{ role: string; content: string }>; temperature?: number; logTitle?: string }) => Promise<string>;
  workspaceDir: string;
  logTitlePrefix?: string;
  appendix?: string;
  signal?: AbortSignal;
}

/**
 * 生成一张 HTML 配图：文本模型出 HTML 源码 → 提取 → body 画框渲染与版面质检 →
 * 有版面问题时带问题清单回炉（最多 SOURCE_MAX_REPAIRS 次），保留问题最少的候选保底采纳。
 */
export async function generateHtmlFigure(request: HtmlFigureRequest, deps: HtmlFigureDeps): Promise<HtmlFigureGeneration> {
  const { frameSize } = request;
  const prompt = String(request.prompt || '').trim();
  if (!prompt) throw new Error('配图内容要求不能为空');
  const systemPrompt = buildHtmlSourceSystemPrompt(deps.appendix || '');
  const userPrompt = buildHtmlFrameUserPrompt(frameSize, prompt);
  const baseMessages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
  const logTitleBase = `${deps.logTitlePrefix || '正文配图源码'}-html`;
  let messages = baseMessages;
  let lastError = '';
  let bestCandidate: { png: Buffer; sourcePath: string; issues: string[]; attempts: number } | null = null;

  for (let attempt = 0; attempt <= SOURCE_MAX_REPAIRS; attempt += 1) {
    if (deps.signal?.aborted) throw new Error('配图生成已取消');
    const response = await deps.chat({
      messages,
      temperature: 0.3,
      logTitle: `${logTitleBase}${attempt ? `-修复${attempt}` : ''}`,
    });

    let source: string;
    try {
      source = extractAiSource(response, 'html');
    } catch (extractError) {
      lastError = (extractError as Error).message;
      if (attempt < SOURCE_MAX_REPAIRS) {
        messages = [
          ...baseMessages,
          { role: 'assistant', content: response },
          { role: 'user', content: `上一版输出未能提取有效源码：${lastError}\n请在上一版内容基础上修正格式与完整性问题，只返回完整的纯源码，不要输出 Markdown 代码围栏或任何解释文字。` },
        ];
      }
      continue;
    }

    const sourcePath = saveSourceFile(deps.workspaceDir, source, HTML_SOURCE_EXTENSION);
    let rendered: Awaited<ReturnType<typeof renderHtmlFrameToPng>>;
    try {
      rendered = await renderHtmlFrameToPng(source, frameSize);
    } catch (renderError) {
      lastError = (renderError as Error).message;
      if (attempt < SOURCE_MAX_REPAIRS) {
        messages = [
          ...baseMessages,
          { role: 'assistant', content: source },
          { role: 'user', content: `上一版源码本地转图渲染失败：${lastError}\n请在上一版源码基础上修正该报错，保持原有准确内容与画框尺寸不变，只返回修正后的完整源码，不要输出 Markdown 代码围栏或解释。` },
        ];
      }
      continue;
    }

    const issues = rendered.layoutIssues || [];
    if (!bestCandidate || issues.length < bestCandidate.issues.length) {
      bestCandidate = { png: rendered.buffer, sourcePath, issues, attempts: attempt + 1 };
    }
    if (!issues.length) break;
    lastError = `版面检查未通过：${issues.join('；')}`;
    if (attempt < SOURCE_MAX_REPAIRS) {
      messages = [
        ...baseMessages,
        { role: 'assistant', content: source },
        { role: 'user', content: `本地渲染版面体检发现以下排版问题：\n- ${issues.join('\n- ')}\n请在上一版源码基础上仅针对上述问题做最小必要修正（保持原有准确数据、主体结构与画框比例不变），只返回修正后的完整源码，不要输出 Markdown 代码围栏或解释。` },
      ];
    }
  }

  if (bestCandidate) {
    const saved = await saveCompressedGeneratedImage(deps.workspaceDir, bestCandidate.png, 'png');
    return {
      asset: saved.asset,
      width: saved.width,
      height: saved.height,
      frameSize,
      attempts: bestCandidate.attempts,
      sourcePath: bestCandidate.sourcePath,
      layoutIssues: bestCandidate.issues,
    };
  }

  throw new Error(`配图生成失败（已自动修复 ${SOURCE_MAX_REPAIRS} 次）：${lastError || '未知错误'}`);
}
