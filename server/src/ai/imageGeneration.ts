// AI 生图纯逻辑（移植自桌面 client/electron/services/aiService.cjs 与 aiImageStyles.cjs）。
// 仅包含风格提示词、请求体构造、尺寸/比例映射与可用性判断，不发起网络请求（网络在 service.ts）。
// 支持的服务商：OpenAI 兼容生图（jinlong / volcengine / agnes / custom）与 Google AI Studio。
// ComfyUI 在 Web 版未移植（设置页也无对应测试入口），统一返回“暂不支持正文配图”。

export const AI_IMAGE_STYLES = {
  realistic_photo: { label: '写实摄影', usage: '现场、作业、环境', hint: '画面采用专业写实摄影风格，真实材质与自然光线，构图克制，适合投标技术方案插图。' },
  product_shot: { label: '设备特写摄影', usage: '实物、部件细节', hint: '画面采用设备产品特写摄影风格，主体突出、背景简洁纯净，材质与细节清晰。' },
  architectural_render: { label: '建筑/场地效果图', usage: '效果图、园区、空间全貌', hint: '画面采用建筑与场地可视化效果图风格，空间尺度清晰，光影自然，整体完成效果明确。' },
  '3d_render': { label: '三维模型渲染', usage: '设备、系统立体构成', hint: '画面采用干净的三维模型渲染风格，材质简洁，光照柔和，体块与部件关系清楚。' },
  isometric_illustration: { label: '轴测插画', usage: '场景布局、系统空间关系', hint: '画面采用等轴测视角的工程插画风格，结构清晰、配色统一克制，空间与分区关系一目了然。' },
  cutaway_illustration: { label: '剖视透视插画', usage: '剖视图、物理结构、原理', hint: '画面采用剖切透视的技术插画风格，剖开外壳或结构层展示内部构造，层次与连接关系清楚。' },
  exploded_view: { label: '爆炸分解图', usage: '组件构成、装配关系', hint: '画面采用爆炸分解图风格，各组成部件沿装配方向有序分离排布，装配关系清楚。' },
  line_drawing: { label: '技术线稿', usage: '工艺、结构、操作要点', hint: '画面采用简洁的单色技术线稿风格，线条规整、疏密有度，重点部位清晰。' },
  cad_drawing: { label: 'CAD工程制图', usage: '平面布置、总图、工程图纸', hint: '画面采用标准 AutoCAD 二维垂直正俯视工程图纸制图风格，纯白图纸底色、标准CAD双线图框与图例表、精确二维正交几何线型与CAD剖面斜线填充图案（Hatch），严禁三维立体、轴测倾斜视角、透视光影与航拍实景照片。' },
  flat_illustration: { label: '扁平矢量插画', usage: '概念图、对比示意', hint: '画面采用扁平矢量插画风格，色块简洁、造型概括，主题关系清晰。' },
} as const;

export type AiImageStyle = keyof typeof AI_IMAGE_STYLES;

export const AI_IMAGE_STYLE_KEYS = Object.keys(AI_IMAGE_STYLES) as AiImageStyle[];

export function isAiImageStyle(value: unknown): value is AiImageStyle {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AI_IMAGE_STYLES, value);
}

/** 已知形式追加对应风格说明；未指定时不附加默认风格，避免覆盖提示词中的画面设计。 */
export function buildImageStylePrompt(prompt: string, style?: unknown): string {
  const hint = isAiImageStyle(style) ? AI_IMAGE_STYLES[style].hint : '';
  return `${prompt}\n\n${hint ? `${hint}\n` : ''}避免出现品牌标识、水印、夸张营销元素和无关文字。`;
}

export const SUPPORTED_AI_IMAGE_PROVIDERS = ['jinlong', 'volcengine', 'agnes', 'custom', 'google-ai-studio'] as const;

export const FRAME_ASPECT_RATIOS: Record<string, string> = {
  square: '1:1',
  wide: '3:2',
  tall: '3:4',
  panorama: '16:9',
};

export const FRAME_IMAGE_SIZES_BY_TIER: Record<string, Record<string, string>> = {
  '1K': { square: '1024x1024', wide: '1248x832', tall: '864x1152', panorama: '1280x720' },
  '2K': { square: '2048x2048', wide: '2496x1664', tall: '1728x2304', panorama: '2560x1440' },
  '4K': { square: '2880x2880', wide: '3456x2304', tall: '2400x3200', panorama: '3840x2160' },
};

const AGNES_2_0_FRAME_SIZES: Record<string, string> = {
  square: '1024x1024',
  wide: '1024x768',
  tall: '768x1024',
  panorama: '1024x768',
};

const IMAGE_4K_CONFIG_SIZES = new Set(['4K', '3840x2160', '2160x3840']);
const IMAGE_2K_CONFIG_SIZES = new Set(['2K', '3K', '2048x2048', '2048x1152']);

/** 根据用户在设置中配置的图片尺寸识别 1K / 2K / 4K 清晰度档位。 */
export function resolveConfiguredImageTier(configuredSize: string): '1K' | '2K' | '4K' {
  if (IMAGE_4K_CONFIG_SIZES.has(configuredSize)) return '4K';
  if (IMAGE_2K_CONFIG_SIZES.has(configuredSize)) return '2K';
  return '1K';
}

/** 按服务商、设置尺寸档位与正文画框比例映射兼容接口的 size 参数；无画框比例时保持设置值。 */
export function resolveOpenAICompatibleImageSize(provider: string, imageConfig: any, frameSize?: unknown): string {
  const configured = String(imageConfig?.image_size || '').trim();
  const hasFrame = typeof frameSize === 'string' && Object.prototype.hasOwnProperty.call(FRAME_ASPECT_RATIOS, frameSize);
  if (!hasFrame || provider === 'custom') {
    return configured || '1024x1024';
  }
  if (provider === 'agnes') {
    const model = String(imageConfig?.model_name || '').trim();
    if (model === 'agnes-image-2.0-flash') return AGNES_2_0_FRAME_SIZES[frameSize as string];
    return configured || '1024x1024';
  }
  return FRAME_IMAGE_SIZES_BY_TIER[resolveConfiguredImageTier(configured)][frameSize as string];
}

const AGNES_IMAGE_2_0_SIZES = new Set(['1024x768', '1024x1024', '768x1024']);
const AGNES_IMAGE_2_1_SIZES = new Set(['1K', '2K', '3K', '4K']);
const AGNES_IMAGE_RATIOS = new Set(['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9']);

function normalizeImageRequestMode(imageConfig: any): 'stream' | 'normal' {
  return imageConfig?.request_mode === 'normal' ? 'normal' : 'stream';
}

/** 按服务商协议构造 OpenAI 兼容生图请求（与桌面 createOpenAICompatibleImageRequestBody 一致）。 */
export function createOpenAICompatibleImageRequestBody(provider: string, imageConfig: any, prompt: string, frameSize?: unknown): Record<string, unknown> {
  const requestMode = normalizeImageRequestMode(imageConfig);
  const model = String(imageConfig?.model_name || '').trim();
  const size = resolveOpenAICompatibleImageSize(provider, imageConfig, frameSize);

  if (provider !== 'agnes') {
    return {
      model,
      prompt,
      size,
      response_format: provider === 'jinlong' ? 'b64_json' : 'url',
      ...(provider === 'volcengine' ? { watermark: imageConfig?.image_watermark === true } : {}),
      ...(requestMode === 'stream' ? { stream: true } : {}),
    };
  }

  if (requestMode === 'stream') {
    throw new Error('Agnes AI 生图仅支持普通请求，请在设置中将请求方式改为普通请求');
  }
  if (size === 'auto') {
    throw new Error('Agnes AI 生图不支持自动尺寸，请在设置中选择具体图片尺寸');
  }
  if (model === 'agnes-image-2.0-flash' && !AGNES_IMAGE_2_0_SIZES.has(size)) {
    throw new Error('Agnes Image 2.0 Flash 仅支持 1024x768、1024x1024 或 768x1024');
  }
  if (model === 'agnes-image-2.1-flash' && !AGNES_IMAGE_2_1_SIZES.has(size)) {
    throw new Error('Agnes Image 2.1 Flash 请使用 1K、2K、3K 或 4K 图片尺寸');
  }

  const body: Record<string, unknown> = {
    model,
    prompt,
    size,
    extra_body: { response_format: 'url' },
  };
  if (model === 'agnes-image-2.1-flash') {
    const frameRatio = typeof frameSize === 'string' ? FRAME_ASPECT_RATIOS[frameSize] : '';
    const configuredRatio = String(imageConfig?.image_ratio || '1:1').trim();
    body.ratio = frameRatio || (AGNES_IMAGE_RATIOS.has(configuredRatio) ? configuredRatio : '1:1');
  }
  return body;
}

/** 构造 Google Gemini 生图请求体，有正文画框比例时同步附带宽高比。 */
export function createGoogleImageRequestBody(prompt: string, imageSize: string, frameSize?: unknown): Record<string, unknown> {
  const generationConfig: Record<string, any> = {
    responseModalities: ['TEXT', 'IMAGE'],
  };
  const normalizedImageSize = String(imageSize || '').trim();
  const aspectRatio = typeof frameSize === 'string' ? FRAME_ASPECT_RATIOS[frameSize] : '';
  if (normalizedImageSize || aspectRatio) {
    generationConfig.imageConfig = {
      ...(normalizedImageSize ? { imageSize: normalizedImageSize } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
    };
  }
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig,
  };
}

export function getEffectiveImageModelConfig(config: any): any {
  const imageConfig = config?.image_model || {};
  if (imageConfig.provider !== 'official') return imageConfig;
  return {
    ...imageConfig,
    api_key: config?.text_model_profiles?.official?.api_key || imageConfig.api_key || '',
  };
}

export interface ImageModelAvailability {
  available: boolean;
  status: string;
  message: string;
}

function trimBaseUrl(baseUrl: any): string {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

/** 按已保存的测试状态和实际请求配置判断生图是否可用（与桌面 getImageModelAvailability 对齐）。 */
export function getImageModelAvailability(config: any): ImageModelAvailability {
  const imageConfig = getEffectiveImageModelConfig(config);
  const provider = String(imageConfig.provider || '');
  if (imageConfig.status !== 'available') {
    return { available: false, status: imageConfig.status || 'untested', message: '生图模型未测试可用' };
  }
  if (!(SUPPORTED_AI_IMAGE_PROVIDERS as readonly string[]).includes(provider)) {
    return { available: false, status: 'unavailable', message: '当前生图服务商暂不支持正文配图' };
  }
  if (!imageConfig.api_key) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型 API Key' };
  }
  if (!imageConfig.model_name) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型名称' };
  }
  if (!trimBaseUrl(imageConfig.base_url)) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型 Base URL' };
  }
  return { available: true, status: 'available', message: '生图模型可用' };
}

export function normalizeImagePrompt(request: any): string {
  const prompt = String(request?.prompt || '').trim();
  if (!prompt) {
    throw new Error('生图提示词为空');
  }
  return buildImageStylePrompt(prompt, request?.style);
}

export function imageExtensionFromMime(mimeType: unknown): string {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized.includes('jpeg') || normalized.includes('jpg')) return 'jpg';
  if (normalized.includes('webp')) return 'webp';
  if (normalized.includes('gif')) return 'gif';
  if (normalized.includes('bmp')) return 'bmp';
  return 'png';
}
