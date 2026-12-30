// 浏览器端 Word 布局测量入口（由 scripts/build-word-layout-page.mjs 打包为 wordLayoutPage.bundle.js）。
// 页面加载 bundle 后暴露 window.wordLayout.readAnchors(url, prefix)，返回页数与指定前缀书签所在页。
// 修改测量逻辑后需重新执行：cd server && npm run build:word-layout
import { openDocumentForExport } from '@docx-editor.dev/core/export';
import { resolveDefaultSurfaceMeasurer, setHarfBuzzWasmUrl } from '@docx-editor.dev/core/layout';

export interface WordPageAnchors {
  pageCount: number;
  pages: number[];
  destinations: Array<[string, number]>;
}

export interface WordLayoutApi {
  readAnchors(url: string, prefix: string): Promise<WordPageAnchors>;
  /** 返回完整版式 JSON（页面/分栏/段落坐标），用于留白检测。 */
  readLayout(url: string): Promise<unknown>;
}

declare global {
  interface Window {
    wordLayout?: WordLayoutApi;
    __layoutReady?: boolean;
  }
}

// HarfBuzz wasm 由 wordLayout.ts 的本地静态服务从 @docx-editor.dev/core/dist 提供。
setHarfBuzzWasmUrl('/vendor/harfbuzz.wasm');

async function loadLayout(url: string): Promise<Record<string, any>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法读取 docx: ' + response.status);
  const buffer = await response.arrayBuffer();
  await document.fonts.ready;
  const metrics = resolveDefaultSurfaceMeasurer(96 / 72, { context: document.createElement('canvas').getContext('2d') });
  if (metrics.producer !== 'canvas-measurer') throw new Error('Word 布局未取得 Canvas 字体测量器');
  const opened = openDocumentForExport(new Uint8Array(buffer), { measurer: metrics.measurer, producer: metrics.producer });
  if (!opened.ok) throw new Error('Word 布局解析失败：' + JSON.stringify(opened));
  try {
    return await opened.session.layout() as Record<string, any>;
  } finally {
    opened.session.dispose();
  }
}

window.wordLayout = {
  async readAnchors(url, prefix) {
    const layout = await loadLayout(url);
    return {
      pageCount: layout.pages.length,
      pages: layout.pages.map((page: any) => page.pageFieldSource?.pageNumber ?? page.index + 1),
      destinations: (layout.destinations || [])
        .filter((destination: any) => destination.anchor?.name?.startsWith(prefix))
        .map((destination: any) => [destination.anchor?.name ?? '', destination.pageIndex] as [string, number]),
    };
  },
  async readLayout(url) {
    const layout = await loadLayout(url);
    // 与桌面 wordLayoutPreload 一致：整份版式经 JSON 往返，去掉不可克隆的内部句柄。
    return JSON.parse(JSON.stringify(layout)) as unknown;
  },
};
window.__layoutReady = true;
