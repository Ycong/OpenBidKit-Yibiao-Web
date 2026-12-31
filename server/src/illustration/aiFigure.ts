// AI 生图配图引擎（移植自桌面 contentGenerationImageTools 的 kind=ai 分支与 aiService.generateImage）。
// 调用生图模型按画框比例出图 → 压缩为 ≤1920×2880 JPEG → 保存为生成图资产。
import { isAiImageStyle, imageExtensionFromMime, type AiImageStyle } from '../ai/imageGeneration';
import type { SavedAsset } from './assets';
import type { FrameSize } from './render';
import { saveCompressedGeneratedImage } from './svgFigure';

export interface AiFigureRequest {
  prompt: string;
  /** 画面形式（AI_IMAGE_STYLES 键名），必填 */
  style?: string;
  frameSize: FrameSize;
  title?: string;
  caption?: string;
}

export interface AiImageResult {
  success: boolean;
  buffer: Buffer;
  mime_type: string;
  provider?: string;
  title?: string;
}

export interface AiFigureDeps {
  generateImage: (request: Record<string, unknown>) => Promise<AiImageResult>;
  workspaceDir: string;
  /** 暗标等场景追加到内容要求末尾的提示词附录。 */
  appendix?: string;
  signal?: AbortSignal;
}

export interface AiFigureGeneration {
  asset: SavedAsset;
  width: number;
  height: number;
  style: AiImageStyle;
  frameSize: FrameSize;
  attempts: number;
  provider?: string;
}

/**
 * 生成一张 AI 配图：校验画面形式 → 调用生图服务 → 压缩落盘。
 * 提示词风格说明由生图服务（normalizeImagePrompt）统一追加，这里只传原始内容要求与 style。
 */
export async function generateAiFigure(request: AiFigureRequest, deps: AiFigureDeps): Promise<AiFigureGeneration> {
  const basePrompt = String(request.prompt || '').trim();
  if (!basePrompt) throw new Error('AI 配图内容要求不能为空');
  const style = String(request.style || '').trim();
  if (!isAiImageStyle(style)) {
    throw new Error(`AI 配图必须指定有效的画面形式（style）：${style || '空'}`);
  }
  if (deps.signal?.aborted) throw new Error('配图生成已取消');
  const appendix = String(deps.appendix || '').trim();
  const prompt = appendix ? `${basePrompt}\n\n${appendix}` : basePrompt;

  const result = await deps.generateImage({
    prompt,
    style,
    frame_size: request.frameSize,
    title: request.title || request.caption || '',
  });
  if (!result?.success || !result.buffer?.length) {
    throw new Error('生图服务未返回有效图片数据');
  }

  const extension = imageExtensionFromMime(result.mime_type);
  const saved = await saveCompressedGeneratedImage(deps.workspaceDir, result.buffer, extension);
  return {
    asset: saved.asset,
    width: saved.width,
    height: saved.height,
    style,
    frameSize: request.frameSize,
    attempts: 1,
    provider: result.provider,
  };
}
