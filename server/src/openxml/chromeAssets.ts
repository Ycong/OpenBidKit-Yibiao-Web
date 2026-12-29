// 页眉页脚装饰资产（OpenXmlHelper 版，移植自桌面 chromeAssetService.cjs buildChromeAssets）。
// 把共享 SVG 生成器的产物栅格化成 PNG 落到工作区，供 C# 助手嵌成锚定浮动图。
// 装饰按内容 hash 命名，配置没变就不重复写盘；与 docxBuilder 复用同一份栅格化缓存（renderChromePngs）。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { renderChromePngs } from '../export/chromeAssets';
import type { ChromeLayout, ChromeTextLayout } from '../export/chrome/index.mjs';

/** 装饰图落地目录（工作区内，相对路径传给 C#）。 */
export const OPENXML_CHROME_ASSET_ROOT = 'openxml-chrome-assets';
const MAX_KEEP_ASSETS = 40;

export interface OpenXmlChromeAssets {
  /** 相对工作区的目录名。 */
  assetRoot: string;
  /** 相对 assetRoot 的文件名；无装饰时为 null。 */
  header: string | null;
  footer: string | null;
  layout: ChromeLayout;
  textLayout: ChromeTextLayout;
}

/** 组装 render-restricted-html-docx 请求里的 chrome_assets 字段。 */
export function buildChromeAssetsPayload(assets: OpenXmlChromeAssets): Record<string, unknown> {
  return {
    root: assets.assetRoot,
    header: assets.header,
    footer: assets.footer,
    header_height_cm: assets.layout.headerHeightCm,
    footer_height_cm: assets.layout.footerHeightCm,
    footer_top_cm: assets.layout.footerTopCm,
    footer_distance_cm: assets.layout.footerDistanceCm,
    header_distance_cm: assets.layout.headerDistanceCm,
    margin_top_cm: assets.layout.marginTopCm,
    margin_bottom_cm: assets.layout.marginBottomCm,
    text_layout: assets.textLayout,
  };
}

async function pruneOldAssets(targetDir: string, keepNames: Array<string | null>): Promise<void> {
  try {
    const keep = new Set(keepNames.filter(Boolean) as string[]);
    const entries = (await fs.readdir(targetDir)).filter((name) => name.endsWith('.png'));
    const stats = await Promise.all(entries.map(async (name) => {
      const stat = await fs.stat(path.join(targetDir, name)).catch(() => null);
      return { name, mtimeMs: stat?.mtimeMs ?? 0 };
    }));
    stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
    await Promise.all(stats
      .filter((entry, index) => !keep.has(entry.name) && index >= MAX_KEEP_ASSETS)
      .map((entry) => fs.rm(path.join(targetDir, entry.name), { force: true }).catch(() => undefined)));
  } catch {
    // 清理失败不影响主流程
  }
}

/**
 * 生成一份页面配置对应的页眉/页脚装饰 PNG 并落盘到工作区。
 * 无装饰（plain 或未启用）时不创建目录、不写文件。
 */
export async function buildChromeAssets(
  workspaceDir: string,
  pageConfig?: Record<string, unknown> | null,
  extraKeep: Array<string | null> = [],
): Promise<OpenXmlChromeAssets> {
  const rendered = await renderChromePngs((pageConfig || {}) as Record<string, unknown>);
  const result: OpenXmlChromeAssets = {
    assetRoot: OPENXML_CHROME_ASSET_ROOT,
    header: null,
    footer: null,
    layout: rendered.layout,
    textLayout: rendered.textLayout,
  };
  if (!rendered.header && !rendered.footer) return result;

  const targetDir = path.join(workspaceDir, OPENXML_CHROME_ASSET_ROOT);
  await fs.mkdir(targetDir, { recursive: true });
  const emit = async (png: { buffer: Buffer } | null, tag: string): Promise<string | null> => {
    if (!png) return null;
    const hash = createHash('sha256').update(png.buffer).digest('hex').slice(0, 16);
    const name = `${tag}-${hash}.png`;
    const file = path.join(targetDir, name);
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, png.buffer);
    }
    return name;
  };
  result.header = await emit(rendered.header, 'header');
  result.footer = await emit(rendered.footer, 'footer');
  await pruneOldAssets(targetDir, [result.header, result.footer, ...extraKeep]);
  return result;
}
