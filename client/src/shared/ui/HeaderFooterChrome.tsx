import { useMemo } from 'react';
import { buildChrome } from '../chrome/index.mjs';
import type { HeaderFooterStyle, PageSetupConfig } from '../types/exportFormat';
import { HEADER_FOOTER_STYLE_OPTIONS, resolveHeaderFooterStyle } from '../types/exportFormat';
import { cn } from '../lib/cn';

const CARD_LABEL_STATE: Record<'selected' | 'idle', string> = {
  selected: 'text-brand',
  idle: 'text-ink-secondary',
};

const THUMB_LINE_WIDTHS = ['w-full', 'w-[82%]', 'w-[68%]', 'w-[54%]'] as const;

function hexLuminance(hex: string): number {
  const raw = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(raw)) return 0;
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000;
}

function contrastText(background: string): string {
  return hexLuminance(background) < 160 ? '#ffffff' : '#111111';
}

function darkenHex(hex: string, amount = 0.18): string {
  const raw = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(raw)) return '#111111';
  const channel = (start: number) => Math.max(0, Math.round(Number.parseInt(raw.slice(start, start + 2), 16) * (1 - amount)));
  return `#${[0, 2, 4].map((start) => channel(start).toString(16).padStart(2, '0')).join('')}`;
}

interface ChromeColors {
  bar: string;
  accent: string;
  onBar: string;
  onAccent: string;
  badge: string;
  slot: string;
}

export function resolveChromeColors(page: PageSetupConfig): ChromeColors {
  const bar = page.chrome_bar_color || '#e8eef5';
  const accent = page.chrome_accent_color || '#536176';
  const onAccent = contrastText(accent);
  return {
    bar,
    accent,
    onBar: contrastText(bar) === '#ffffff' ? '#ffffff' : accent,
    onAccent,
    badge: darkenHex(accent, 0.12),
    slot: onAccent,
  };
}

/**
 * 样式缩略图 —— 和模板预览、正式导出吃同一套 SVG 生成器。
 *
 * 之前这里是用 CSS 另画的一套，是第四份平行实现，选择器里看到的和真实产出对不上。
 * 现在直接渲染装饰 SVG（矢量，不需要栅格化），所见即所得。
 */
export function HeaderFooterStyleThumb({ style, bar, accent }: {
  style: HeaderFooterStyle;
  bar: string;
  accent: string;
}) {
  const { headerSvg, footerSvg, layout } = useMemo(() => buildChrome({
    header_footer_style: style,
    header_enabled: true,
    header_text: ' ',
    footer_enabled: true,
    footer_text: ' ',
    page_number_enabled: true,
    chrome_bar_color: bar || '#e8eef5',
    chrome_accent_color: accent || '#536176',
  }), [style, bar, accent]);

  const dataUrl = (svg: string | null) => (svg
    ? `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
    : undefined);

  // 缩略图按纸张真实比例排版，装饰高度也按比例，一眼能看出占多大分量
  const pct = (cm: number) => `${(cm / layout.heightCm) * 100}%`;

  return (
    <span
      className="flex w-full max-w-[92px] flex-col overflow-hidden rounded-[3px] bg-surface outline outline-1 -outline-offset-1 outline-line transition-[transform,box-shadow] duration-[var(--yb-duration-fast)] motion-reduce:transition-none"
      aria-hidden="true"
    >
      {headerSvg ? (
        <span
          className="w-full shrink-0 bg-center bg-no-repeat [background-size:100%_100%]"
          style={{ height: pct(layout.headerHeightCm), backgroundImage: dataUrl(headerSvg) }}
        />
      ) : null}
      <span className="flex min-h-0 flex-1 flex-col justify-center gap-[11%] px-[14%] py-[12%]">
        {THUMB_LINE_WIDTHS.map((widthClass) => (
          <i key={widthClass} className={cn('block h-0.5 rounded-[1px] bg-line', widthClass)} />
        ))}
      </span>
      {footerSvg ? (
        <span
          className="w-full shrink-0 bg-center bg-no-repeat [background-size:100%_100%]"
          style={{ height: pct(layout.footerHeightCm), backgroundImage: dataUrl(footerSvg) }}
        />
      ) : null}
    </span>
  );
}


interface StylePickerProps {
  value: HeaderFooterStyle;
  bar: string;
  accent: string;
  onChange: (style: HeaderFooterStyle) => void;
}

export function HeaderFooterStylePicker({ value, bar, accent, onChange }: StylePickerProps) {
  return (
    <div className="grid grid-cols-4 gap-x-2.5 gap-y-3 max-[860px]:grid-cols-[repeat(auto-fill,minmax(84px,1fr))]" role="radiogroup" aria-label="页眉页脚样式">
      {HEADER_FOOTER_STYLE_OPTIONS.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className="flex min-w-0 cursor-pointer flex-col items-center gap-2.5 border-0 bg-transparent p-0 text-ink-secondary outline-none focus-visible:outline-none"
            onClick={() => onChange(option.value)}
            role="radio"
            aria-checked={selected}
            title={option.description}
          >
            <HeaderFooterStyleThumb style={option.value} bar={bar} accent={accent} />
            <strong className={cn('text-center text-xs font-bold leading-[1.3]', selected ? CARD_LABEL_STATE.selected : CARD_LABEL_STATE.idle)}>
              {option.label}
            </strong>
          </button>
        );
      })}
    </div>
  );
}
