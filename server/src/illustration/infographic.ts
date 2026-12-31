// AntV Infographic 信息图子引擎（移植自桌面 localImageRenderService.cjs 的 Infographic 部分）。
// 在无头 Chromium 页面中加载 @antv/infographic UMD 包，离线接管字体与本地图标字典，
// 用 DSL 渲染信息图并按 1240 × H 画框、2 倍像素截图。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DESIGN_WIDTH, frameHeightOf, waitForFontsAndLayout, withRenderPage, type FrameSize } from './render';

const INFOGRAPHIC_RENDER_WAIT_MS = 12_000;
const HTML_MAX_DESIGN_HEIGHT = 1800;

interface IconDict {
  INFOGRAPHIC_ICONS: Record<string, string>;
  ICON_ALIASES: Record<string, string>;
  FALLBACK_ICON_SVG: string;
}

let cachedBundle: string | null = null;
let cachedIconsPromise: Promise<IconDict> | null = null;

function loadInfographicBundle(): string {
  if (!cachedBundle) {
    const require = createRequire(import.meta.url);
    const entryPath = require.resolve('@antv/infographic');
    const bundlePath = path.resolve(path.dirname(entryPath), '..', 'dist', 'infographic.min.js');
    cachedBundle = fs.readFileSync(bundlePath, 'utf8');
  }
  return cachedBundle;
}

function loadIconDict(): Promise<IconDict> {
  if (!cachedIconsPromise) {
    cachedIconsPromise = import(new URL('./resources/infographicIcons.mjs', import.meta.url).href) as Promise<IconDict>;
  }
  return cachedIconsPromise;
}

// 构造 AntV Infographic 离屏渲染壳页面（固定画框、白底、中文字体）。
function buildInfographicShellDocument(width: number, height: number): string {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      background: #ffffff !important;
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
    }
    #yibiao-infographic-root {
      overflow: hidden;
      background: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    #yibiao-infographic-root > svg {
      display: block;
    }
  </style>
  <style id="yibiao-infographic-size">
    html, body { width: ${safeWidth}px !important; height: ${safeHeight}px !important; }
    #yibiao-infographic-root { width: ${safeWidth}px; height: ${safeHeight}px; }
  </style>
</head>
<body>
  <div id="yibiao-infographic-root"></div>
</body>
</html>`;
}

// 离线字体接管、本地图标注册，并挂载渲染与清理函数（与桌面 buildInfographicInitScript 等价）。
export function buildInfographicInitScript(dict: IconDict): string {
  const dictPayload = JSON.stringify({
    icons: dict.INFOGRAPHIC_ICONS,
    aliases: dict.ICON_ALIASES,
    fallbackIcon: dict.FALLBACK_ICON_SVG,
  });
  return `(() => {
    const lib = window.AntVInfographic;
    if (!lib || !lib.Infographic) return { error: '本地 AntV Infographic 渲染引擎加载失败' };
    const dict = ${dictPayload};
    // 禁用内置远端字体 CSS，改为本机系统中文字体，保证 100% 离线且无外网等待。
    const cjkFont = 'Microsoft YaHei, PingFang SC, Noto Sans SC, sans-serif';
    for (const font of (lib.getFonts ? lib.getFonts() : [])) {
      const family = String(font.fontFamily || '').replace(/^["']|["']$/g, '');
      if (family) lib.registerFont({ fontFamily: family, name: font.name || family, baseUrl: '', fontWeight: {} });
    }
    if (lib.setDefaultFont) lib.setDefaultFont(cjkFont);

    const iconKeys = Object.keys(dict.icons);
    const resolveOfflineSvg = (raw) => {
      const text = String(raw || '').trim();
      if (!text) return dict.fallbackIcon;
      const lower = text.toLowerCase();
      const stripped = lower.replace(/^(?:local|mdi|lucide|icon|ref:custom):?\\//, '').replace(/^(?:local|mdi|lucide):/, '').trim();
      if (dict.icons[stripped]) return dict.icons[stripped];
      if (dict.aliases[stripped]) return dict.icons[dict.aliases[stripped]];
      for (const [alias, target] of Object.entries(dict.aliases)) {
        if (lower.includes(alias) || text.includes(alias)) return dict.icons[target];
      }
      for (const key of iconKeys) {
        if (stripped.includes(key)) return dict.icons[key];
      }
      return dict.fallbackIcon;
    };
    lib.registerResourceLoader((resourceCfg) => lib.loadSVGResource(resolveOfflineSvg(resourceCfg?.data)));

    // 加宽有向流程图默认层距与时序交互图节点宽度，避免横向连线文字贴箭头或 6 字以上节点孤字拆行。
    for (const key of lib.getTemplates()) {
      const isLr = key.startsWith('relation-dagre-flow-lr-');
      const isTb = !isLr && key.startsWith('relation-dagre-flow-tb-');
      if (isLr || isTb) {
        const tpl = lib.getTemplate(key);
        if (tpl && tpl.design && tpl.design.structure) {
          lib.registerTemplate(key, {
            ...tpl,
            design: {
              ...tpl.design,
              structure: {
                ...tpl.design.structure,
                ranksep: isLr ? 130 : 84,
                nodesep: 56,
              },
            },
          });
        }
        continue;
      }
      if (key.startsWith('sequence-interaction-')) {
        const tpl = lib.getTemplate(key);
        if (tpl && tpl.design && tpl.design.item && !Array.isArray(tpl.design.item)) {
          const isPill = tpl.design.item.type === 'rounded-rect-node';
          lib.registerTemplate(key, {
            ...tpl,
            design: {
              ...tpl.design,
              item: {
                ...tpl.design.item,
                width: isPill ? 220 : Math.max(Number(tpl.design.item.width) || 0, 196),
                ...(isPill ? { height: 54 } : {}),
              },
            },
          });
        }
      }
    }

    window.__yibiaoActiveInfographic = null;
    window.__yibiaoCleanupInfographic = () => {
      if (window.__yibiaoActiveInfographic) {
        try { window.__yibiaoActiveInfographic.destroy(); } catch {}
        window.__yibiaoActiveInfographic = null;
      }
      const container = document.getElementById('yibiao-infographic-root');
      if (container) container.replaceChildren();
    };

    window.__yibiaoRenderInfographic = async (cfg) => {
      window.__yibiaoCleanupInfographic();
      const sizeStyle = document.getElementById('yibiao-infographic-size');
      if (sizeStyle) {
        sizeStyle.textContent = 'html, body { width: ' + cfg.width + 'px !important; height: ' + cfg.height + 'px !important; } #yibiao-infographic-root { width: ' + cfg.width + 'px; height: ' + cfg.height + 'px; }';
      }

      const parsed = lib.parseSyntax(cfg.dsl);
      if (parsed.errors && parsed.errors.length) {
        const detail = parsed.errors.slice(0, 5).map((e) => '第' + (e.line || '?') + '行 ' + (e.message || e.code || '语法错误')).join('；');
        return { error: 'Infographic DSL 语法错误：' + detail };
      }
      const templateName = parsed.options && parsed.options.template;
      if (!templateName || !lib.getTemplate(templateName)) {
        return { error: '未知的 Infographic 模板名：' + (templateName || '空') + '，请从提示词列出的精选模板中选择' };
      }

      const container = document.getElementById('yibiao-infographic-root');
      return await new Promise((resolve) => {
        let settled = false;
        let renderError = '';
        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (result && result.error) {
            window.__yibiaoCleanupInfographic();
          }
          resolve(result);
        };
        const timer = setTimeout(() => {
          finish({ error: renderError || 'Infographic 渲染超时', timedOut: true });
        }, cfg.waitMs);

        const infographic = new lib.Infographic({
          container,
          padding: 0,
          theme: 'light',
          themeConfig: cfg.monochrome ? {
            colorBg: '#ffffff',
            colorPrimary: '#222222',
            palette: ['#111111', '#2b2b2b', '#444444', '#5e5e5e', '#777777', '#333333'],
            base: { text: { 'font-family': cjkFont } },
          } : {
            colorBg: '#ffffff',
            colorPrimary: '#1d4ed8',
            palette: ['#1d4ed8', '#0284c7', '#0f766e', '#2563eb', '#0d9488', '#334155'],
            base: { text: { 'font-family': cjkFont } },
          },
        });
        window.__yibiaoActiveInfographic = infographic;
        infographic.on('error', (err) => {
          if (Array.isArray(err)) renderError = err.map((e) => e.message || String(e)).join('；');
          else renderError = (err && err.message) || String(err || 'Infographic 渲染失败');
        });
        const verifySvg = () => {
          const svgEl = container && container.querySelector('svg');
          if (!svgEl) return finish({ error: renderError || 'Infographic 未生成有效 <svg>' });
          // 移除隐藏编辑器按钮组与旧视口背景块，使 getBBox() 精确测量真实图形与文字边界。
          svgEl.querySelectorAll('[data-element-type="btns-group"], [data-element-type="background"]').forEach((el) => el.remove());
          const hasVisible = Array.from(svgEl.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line, text, use')).some((el) => {
            if (el.closest('defs, clipPath, mask, pattern, marker, symbol')) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 || rect.height > 0;
          });
          if (!hasVisible) return finish({ error: renderError || 'Infographic 渲染结果为空，请检查 data 字段是否与模板匹配' });
          const bbox = svgEl.getBBox();
          if (!(bbox.width > 0 && bbox.height > 0)) {
            return finish({ error: renderError || 'Infographic 矢量边界尺寸为空' });
          }
          const pad = 32;
          const maxW = Math.max(320, Number(cfg.width) || 1240);
          const maxH = Math.max(200, Number(cfg.maxHeight) || 1800);
          const scale = Math.min(1.6, (maxW - pad * 2) / bbox.width, (maxH - pad * 2) / bbox.height);
          const targetWidth = Math.max(320, Math.round(bbox.width * scale + pad * 2));
          const targetHeight = Math.max(200, Math.round(bbox.height * scale + pad * 2));
          const svgPadX = ((targetWidth - bbox.width * scale) / 2) / scale;
          const svgPadY = ((targetHeight - bbox.height * scale) / 2) / scale;
          svgEl.setAttribute('viewBox', (bbox.x - svgPadX) + ' ' + (bbox.y - svgPadY) + ' ' + (bbox.width + svgPadX * 2) + ' ' + (bbox.height + svgPadY * 2));
          svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
          svgEl.setAttribute('width', String(targetWidth));
          svgEl.setAttribute('height', String(targetHeight));
          svgEl.style.width = targetWidth + 'px';
          svgEl.style.height = targetHeight + 'px';
          svgEl.style.backgroundColor = '#ffffff';
          if (sizeStyle) {
            sizeStyle.textContent = 'html, body { width: ' + targetWidth + 'px !important; height: ' + targetHeight + 'px !important; } #yibiao-infographic-root { width: ' + targetWidth + 'px; height: ' + targetHeight + 'px; }';
          }
          finish({ ok: true, width: targetWidth, height: targetHeight });
        };
        infographic.on('loaded', () => setTimeout(verifySvg, 80));
        try {
          infographic.render(cfg.dsl);
        } catch (err) {
          finish({ error: 'Infographic 渲染异常：' + (err && err.message ? err.message : String(err)) });
        }
      });
    };
    return { ok: true };
  })()`;
}

export function buildInfographicInvokeScript(dsl: string, width: number, height: number, waitMs: number, monochrome = false): string {
  const payload = JSON.stringify({
    dsl: String(dsl || ''),
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    maxHeight: HTML_MAX_DESIGN_HEIGHT,
    waitMs,
    monochrome: Boolean(monochrome),
  });
  return `window.__yibiaoRenderInfographic(${payload})`;
}

export interface InfographicRenderOptions {
  frameSize: FrameSize;
  deviceScaleFactor?: number;
  waitMs?: number;
  /** 暗标模式：强制灰阶主题。 */
  monochrome?: boolean;
}

/** 离屏运行 @antv/infographic 引擎渲染信息图 DSL（纯本地字体与图标字典，无外网请求）。 */
export async function renderInfographicToPng(dslSource: string, options: InfographicRenderOptions): Promise<Buffer> {
  const width = DESIGN_WIDTH;
  const height = frameHeightOf(options.frameSize);
  const dsl = String(dslSource || '').trim();
  if (!dsl) throw new Error('Infographic DSL 源码不能为空');
  if (/\bref:(?:remote|url|search):/i.test(dsl)) {
    throw new Error('Infographic 源码禁止引用外网资源（ref:remote/url/search），请使用内置离线图标名称');
  }
  const deviceScaleFactor = options.deviceScaleFactor ?? 2;
  const waitMs = options.waitMs ?? INFOGRAPHIC_RENDER_WAIT_MS;
  const bundle = loadInfographicBundle();
  const icons = await loadIconDict();

  return withRenderPage({ width, height, deviceScaleFactor }, async (page) => {
    await page.setContent(buildInfographicShellDocument(width, height), { waitUntil: 'load' });
    await page.addScriptTag({ content: bundle });
    const initResult = (await page.evaluate(buildInfographicInitScript(icons))) as { error?: string } | undefined;
    if (initResult?.error) throw new Error(initResult.error);
    const rendered = (await page.evaluate(
      buildInfographicInvokeScript(dsl, width, height, waitMs, options.monochrome === true),
    )) as { error?: string; width?: number; height?: number } | undefined;
    if (rendered?.error) throw new Error(rendered.error);
    const targetWidth = Math.max(1, Math.round(Number(rendered?.width) || width));
    const targetHeight = Math.max(1, Math.round(Number(rendered?.height) || height));
    await page.setViewportSize({ width: targetWidth, height: targetHeight });
    await page.waitForTimeout(120);
    await waitForFontsAndLayout(page);
    return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: targetWidth, height: targetHeight } });
  });
}
