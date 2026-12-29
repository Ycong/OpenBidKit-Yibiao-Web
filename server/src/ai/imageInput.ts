// 多模态消息准备：把 local_image 本地文件转成 OpenAI Chat Completions 的 image_url 数据块。
// Web 无 Electron nativeImage，使用 playwright-core 的 Chromium Canvas 缩放并按 JPEG 编码。
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from '../illustration/render';

const MULTIMODAL_IMAGE_MAX_EDGE = 2048;
const MULTIMODAL_IMAGE_JPEG_QUALITY = 0.85;
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function hasImageContent(messages: any[]): boolean {
  return messages.some((message) => Array.isArray(message?.content)
    && message.content.some((part: any) => part?.type === 'local_image' || part?.type === 'image_url'));
}

function ensureMultimodalEnabled(config: any, messages: any[]): void {
  if (config?.multimodal_enabled) return;
  if (hasImageContent(messages)) {
    throw new Error('当前文本模型未开启多模态支持，请在设置中开启后重试');
  }
}

function normalizeSystemMessages(sourceMessages: any[]): any[] {
  // 部分推理服务要求 system 消息必须在首位；合并所有 system 消息并置前。
  const systemParts = sourceMessages
    .filter((message) => message?.role === 'system')
    .map((message) => message.content)
    .filter((content) => (Array.isArray(content) ? content.length > 0 : String(content || '').trim()));
  const nonSystemMessages = sourceMessages.filter((message) => message?.role !== 'system');
  const systemContent = systemParts.some(Array.isArray)
    ? systemParts.flatMap((content, index) => [
      ...(index > 0 ? [{ type: 'text', text: '\n\n' }] : []),
      ...(Array.isArray(content) ? content : [{ type: 'text', text: content }]),
    ])
    : systemParts.join('\n\n');
  return systemParts.length
    ? [{ role: 'system', content: systemContent }, ...nonSystemMessages]
    : nonSystemMessages;
}

async function compressLocalImages(filePaths: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const uniquePaths = Array.from(new Set(filePaths));
  if (!uniquePaths.length) return result;
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('未找到可用的 Chromium/Chrome，无法读取图片：请设置 YIBIAO_CHROMIUM_EXECUTABLE 或安装 Chromium');
  }
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body><canvas id="c"></canvas></body></html>');
    for (const filePath of uniquePaths) {
      const normalizedPath = String(filePath || '').trim();
      if (!normalizedPath) throw new Error('本地图片路径不能为空');
      try {
        const buffer = await fs.readFile(normalizedPath);
        const ext = path.extname(normalizedPath).toLowerCase();
        const mime = IMAGE_MIME_BY_EXT[ext];
        if (!mime) throw new Error(`不支持的图片格式（${ext || '无扩展名'}）`);
        const source = `data:${mime};base64,${buffer.toString('base64')}`;
        const dataUrl = await page.evaluate(async ({ source, edge, quality }: { source: string; edge: number; quality: number }) => {
          const image = new Image();
          image.src = source;
          await image.decode();
          const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
          const width = Math.max(1, Math.round(image.naturalWidth * scale));
          const height = Math.max(1, Math.round(image.naturalHeight * scale));
          const canvas = document.querySelector('canvas') as HTMLCanvasElement;
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d');
          if (!context) return '';
          context.drawImage(image, 0, 0, width, height);
          return canvas.toDataURL('image/jpeg', quality);
        }, { source, edge: MULTIMODAL_IMAGE_MAX_EDGE, quality: MULTIMODAL_IMAGE_JPEG_QUALITY });
        if (!dataUrl) throw new Error('图片压缩结果为空');
        result.set(normalizedPath, dataUrl);
      } catch (error: any) {
        throw new Error(`图片读取或压缩失败（${path.basename(normalizedPath)}）：${error?.message || '未知错误'}`);
      }
    }
    return result;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** 与桌面 aiService 的 prepareMultimodalMessages 对齐：校验开关、合并 system 消息、转换本地图片。 */
export async function prepareMultimodalMessages(config: any, messages: any): Promise<any[]> {
  const sourceMessages = Array.isArray(messages) ? messages : [];
  ensureMultimodalEnabled(config, sourceMessages);
  const normalizedMessages = normalizeSystemMessages(sourceMessages);
  const localPaths: string[] = [];
  for (const message of normalizedMessages) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type === 'local_image' && part?.path) localPaths.push(String(part.path));
    }
  }
  const images = await compressLocalImages(localPaths);
  const preparedMessages: any[] = [];
  for (const message of normalizedMessages) {
    if (!Array.isArray(message?.content)) {
      preparedMessages.push(message);
      continue;
    }
    const content: any[] = [];
    for (const part of message.content) {
      if (part?.type !== 'local_image') {
        content.push(part);
        continue;
      }
      const dataUrl = images.get(String(part.path || ''));
      if (!dataUrl) {
        throw new Error('图片读取或压缩失败：本地图片未准备');
      }
      content.push({
        type: 'image_url',
        image_url: {
          url: dataUrl,
          ...(part.detail ? { detail: part.detail } : {}),
        },
      });
    }
    preparedMessages.push({ ...message, content });
  }
  return preparedMessages;
}

export function hasMultimodalImage(messages: any): boolean {
  return hasImageContent(Array.isArray(messages) ? messages : []);
}
