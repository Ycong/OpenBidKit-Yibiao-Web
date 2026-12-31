// 双层 PDF / 离线 OCR API 客户端：沿用 shared/api/http（自动注入 /api 前缀、Bearer 与 X-Project-Id）。
import { http } from '../../shared/api/http';
import type { DualLayerPdfEnvironment, DualLayerPdfState, DualLayerPdfUploadResult } from './types';

export function dualLayerPdfError(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data;
  if (data?.error) return data.error;
  if (data?.message) return data.message;
  return error instanceof Error && error.message ? error.message : fallback;
}

export const dualLayerPdfApi = {
  async getState(): Promise<DualLayerPdfState> {
    const response = await http.get<DualLayerPdfState>('/dual-layer-pdf/state', { timeout: 30000 });
    return response.data;
  },

  async getEnvironment(): Promise<DualLayerPdfEnvironment> {
    const response = await http.get<DualLayerPdfEnvironment>('/dual-layer-pdf/environment', { timeout: 30000 });
    return response.data;
  },

  async uploadFiles(files: File[]): Promise<DualLayerPdfUploadResult> {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    const response = await http.post<DualLayerPdfUploadResult>('/dual-layer-pdf/files', form, { timeout: 5 * 60 * 1000 });
    return response.data;
  },

  async start(): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/start', {}, { timeout: 60000 });
    return response.data;
  },

  async cancel(): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/cancel');
    return response.data;
  },

  async retry(itemId: string): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/retry', { itemId });
    return response.data;
  },

  async remove(itemId: string): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/remove', { itemId });
    return response.data;
  },

  async clear(): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/clear');
    return response.data;
  },

  async setOptions(options: { ocrEnabled?: boolean; pdfEnabled?: boolean; imageZipEnabled?: boolean }): Promise<DualLayerPdfState> {
    const response = await http.post<DualLayerPdfState>('/dual-layer-pdf/options', options);
    return response.data;
  },

  async uploadOcrPackage(file: File): Promise<DualLayerPdfEnvironment> {
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await http.post<DualLayerPdfEnvironment>('/dual-layer-pdf/ocr-package', form, { timeout: 10 * 60 * 1000 });
    return response.data;
  },

  /** 带鉴权取回 PDF 字节并在浏览器触发下载（不把 JWT 放进 URL）。 */
  async download(itemId: string, fileName: string): Promise<void> {
    const response = await http.get<Blob>(`/dual-layer-pdf/download/${encodeURIComponent(itemId)}`, {
      responseType: 'blob',
      timeout: 5 * 60 * 1000,
    });
    const url = URL.createObjectURL(response.data);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName || 'dual-layer.pdf';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },

  /** 下载逐页图片 ZIP（需开启 imageZipEnabled 并完成转换）。 */
  async downloadImages(itemId: string, fileName: string): Promise<void> {
    const response = await http.get<Blob>(`/dual-layer-pdf/download/${encodeURIComponent(itemId)}/images`, {
      responseType: 'blob',
      timeout: 5 * 60 * 1000,
    });
    const url = URL.createObjectURL(response.data);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName || '逐页图片.zip';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
};
