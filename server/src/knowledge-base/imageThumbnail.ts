// 图片知识库缩略图生成（Web 版，替代桌面 Electron nativeImage）。
// 复用 illustration/render 的浏览器实例池与并发闸门，在 Chromium Canvas 中缩放并编码为 JPEG。
// 浏览器不可用、格式不支持或生成失败时返回 null，调用方回退原图，不阻断上传/列表。
import { withRenderPage } from '../illustration/render';

const THUMBNAIL_WIDTH = 400;
const THUMBNAIL_JPEG_QUALITY = 0.72;
const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);

export async function generateKnowledgeImageThumbnail(buffer: Buffer, mimeType: string): Promise<Buffer | null> {
  if (!RASTER_MIMES.has(mimeType) || !buffer.length) return null;
  const source = `data:${mimeType};base64,${buffer.toString('base64')}`;
  try {
    const dataUrl = await withRenderPage({ width: THUMBNAIL_WIDTH, height: THUMBNAIL_WIDTH, deviceScaleFactor: 1 }, async (page) => {
      await page.setContent('<!doctype html><html><body><canvas id="kb-thumbnail"></canvas></body></html>');
      return await page.evaluate(async ({ imageSource, width, quality }: { imageSource: string; width: number; quality: number }) => {
        try {
          const image = new Image();
          image.src = imageSource;
          await image.decode();
          if (!image.naturalWidth || !image.naturalHeight) return null;
          const scale = Math.min(1, width / image.naturalWidth);
          const targetWidth = Math.max(1, Math.round(image.naturalWidth * scale));
          const targetHeight = Math.max(1, Math.round(image.naturalHeight * scale));
          const canvas = document.querySelector('#kb-thumbnail') as HTMLCanvasElement | null;
          if (!canvas) return null;
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const context = canvas.getContext('2d');
          if (!context) return null;
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, targetWidth, targetHeight);
          context.drawImage(image, 0, 0, targetWidth, targetHeight);
          return canvas.toDataURL('image/jpeg', quality);
        } catch {
          return null;
        }
      }, { imageSource: source, width: THUMBNAIL_WIDTH, quality: THUMBNAIL_JPEG_QUALITY });
    });
    if (!dataUrl) return null;
    const commaIndex = dataUrl.indexOf(',');
    if (commaIndex < 0) return null;
    return Buffer.from(dataUrl.slice(commaIndex + 1), 'base64');
  } catch {
    return null;
  }
}
