import * as Dialog from '@radix-ui/react-dialog';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useToast } from '../../../shared/ui';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  DialogClose,
  DialogContent,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Tabs,
  WorkflowActionBar,
  type InputProps,
  type SelectProps,
} from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import { pageShell } from '../../../shared/ui/patterns';
import { useAuth } from '../../../shared/api/auth';
import type { WorkflowActionGroup } from '../../../shared/ui/primitives';
import type {
  BodyTextStyleConfig,
  ExportFormatConfig,
  HeadingBorderConfig,
  HeadingNumberingFormat,
  HeadingStyleConfig,
  ImageStyleConfig,
  ListStyle,
  OrderedListStyle,
  HeaderFooterStyle,
  PageNumberPad,
  PageSetupConfig,
  PaperSize,
  TableCellStyleConfig,
  TableStyleConfig,
} from '../../../shared/types/exportFormat';
import {
  ALIGNMENT_OPTIONS,
  DEFAULT_EXPORT_FORMAT,
  FONT_OPTIONS,
  HEADING_LEVEL_LABELS,
  HEADING_NUMBERING_FORMAT_OPTIONS,
  LIST_STYLE_OPTIONS,
  ORDERED_LIST_STYLE_OPTIONS,
  PAPER_DIMENSIONS,
  PAPER_SIZES,
  PAGE_NUMBER_PAD_OPTIONS,
  SIZE_OPTIONS,
  TABLE_CELL_ALIGNMENT_OPTIONS,
  isDecorativeHeaderFooterStyle,
  isHtmlHeaderFooterStyle,
  resolveHeaderFooterStyle,
  usesHeaderTextColor,
} from '../../../shared/types/exportFormat';
import { HeaderFooterStylePicker, resolveChromeColors } from '../../../shared/ui/HeaderFooterChrome';
import {
  FOOTER_CHROME_HEIGHT_RANGE_CM,
  HEADER_CHROME_HEIGHT_RANGE_CM,
  buildChrome,
  resolveChromeGeometryDefaults,
  type ChromeTextBox,
} from '../../../shared/chrome/index.mjs';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { formatOutlineNumber, formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import type { OutlineItem, WordExportProgressEvent } from '../../../shared/types';
import {
  EXPORT_LAYOUT_PRESETS,
  EXPORT_THEME_PRESETS,
  applyExportLayoutPreset,
  applyExportThemePreset,
} from '../exportFormatPresets';

type TemplateTab = 'quick' | 'layout' | 'cover' | 'heading' | 'body' | 'table' | 'image';
type TableCellStyleKey = 'header_row' | 'first_column' | 'body_cell';

interface ExportFormatPageProps {
  mode?: 'create' | 'edit';
  templateId?: string | null;
  onBack?: () => void;
}

const templateTabs: Array<{ id: TemplateTab; label: string }> = [
  { id: 'quick', label: '快捷设置' },
  { id: 'layout', label: '布局设置' },
  { id: 'cover', label: '封皮' },
  { id: 'heading', label: '标题样式' },
  { id: 'body', label: '正文样式' },
  { id: 'table', label: '表格样式' },
  { id: 'image', label: '图片设置' },
];

const SETTINGS_GRID = 'grid gap-4 p-5 min-[640px]:grid-cols-2';
const COLOR_INPUT_CLASS = 'h-9 w-16 cursor-pointer p-1';
const NOTE_CODE = 'inline-block rounded-md border border-brand-subtle bg-surface px-1.5 py-0.5 font-mono text-xs leading-[1.45] text-brand whitespace-nowrap';
const NOTE_ITEM = 'grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 rounded-lg border border-brand-subtle bg-surface p-2.5';

const FONT_OPTION_STATE: Record<'selected' | 'idle', string> = {
  selected: 'bg-brand-subtle text-brand',
  idle: 'bg-transparent text-ink hover:bg-brand-subtle hover:text-brand',
};

const HEADING_CARD_STATE: Record<'expanded' | 'collapsed', string> = {
  expanded: 'border-brand',
  collapsed: 'border-line',
};

const HEADING_CHEVRON_STATE: Record<'open' | 'closed', string> = {
  open: 'rotate-90',
  closed: 'rotate-0',
};

const BULLET_OPTION_STATE: Record<'active' | 'idle', string> = {
  active: 'border-brand bg-brand-subtle text-brand',
  idle: 'border-line bg-surface-subtle text-ink-secondary hover:border-brand hover:text-brand',
};

const PREVIEW_HEADING_LEVEL: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'min-h-[36pt] py-[7pt] [background:var(--ef-chapter-row-1-background,transparent)]',
  2: 'min-h-[30pt] py-[6pt] [background:var(--ef-chapter-row-2-background,transparent)]',
  3: 'min-h-[26pt] py-[5pt] [background:var(--ef-chapter-row-3-background,transparent)]',
  4: 'min-h-[23pt] py-[4pt] [background:var(--ef-chapter-row-4-background,transparent)]',
  5: 'min-h-[21pt] py-[3pt] [background:var(--ef-chapter-row-5-background,transparent)]',
  6: 'min-h-[20pt] py-[3pt] [background:var(--ef-chapter-row-6-background,transparent)]',
};

const PREVIEW_LEAF_TITLE_LEVEL: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: '[background:var(--ef-chapter-row-1-background,transparent)]',
  2: '[background:var(--ef-chapter-row-2-background,transparent)]',
  3: '[background:var(--ef-chapter-row-3-background,transparent)]',
  4: '[background:var(--ef-chapter-row-4-background,transparent)]',
  5: '[background:var(--ef-chapter-row-5-background,transparent)]',
  6: '[background:var(--ef-chapter-row-6-background,transparent)]',
};

const PAPER_CLASS = 'yb-paper-scope relative flex flex-col self-start overflow-hidden rounded-[2px] box-border max-w-none origin-top-left [width:var(--ef-page-width,210mm)] [height:var(--ef-page-height,297mm)] [min-height:var(--ef-page-height,297mm)] [aspect-ratio:var(--ef-page-aspect,210/297)] [padding-top:var(--ef-page-padding-top,2cm)] [padding-right:var(--ef-page-padding-right,2cm)] [padding-bottom:var(--ef-page-padding-bottom,2cm)] [padding-left:var(--ef-page-padding-left,2cm)] [font-family:var(--ef-body-font,SimSun,serif)] [font-size:var(--ef-body-size,12pt)] [line-height:var(--ef-body-line-height,1.5)]';
const PAPER_BODY_CLASS = 'relative z-[1] flex-auto min-h-0 overflow-hidden';
const PAPER_PAGE_HEADER_CLASS = 'relative z-[1] mb-[18px] pb-2 border-b border-line [color:var(--ef-header-color,var(--yb-text-soft))] [font-family:var(--ef-header-font,SimSun,serif)] [font-size:var(--ef-header-size,9pt)] [text-align:var(--ef-header-align,center)]';
const PAPER_PAGE_FOOTER_CLASS = 'relative z-[1] mt-6 pt-2 border-t border-line [color:var(--ef-footer-color,var(--yb-text-soft))] [font-family:var(--ef-footer-font,SimSun,serif)] [font-size:var(--ef-footer-size,9pt)] [text-align:var(--ef-footer-align,center)] [&_span+span]:ml-[18px]';
const PAPER_CHROME_LAYER_CLASS = 'absolute inset-0 z-[2] pointer-events-none';
const PAPER_CHROME_BAND_CLASS = 'absolute left-0 w-full bg-center bg-no-repeat [background-size:100%_100%]';
const CHAPTER_FRAME_CLASS = 'm-0 overflow-visible bg-surface [border:var(--ef-chapter-frame-border,none)] [.preview-block+.preview-block_&]:border-t-0';
const CHAPTER_HEADING_ROW_CLASS = 'grid items-center box-border border-b-0';
const CHAPTER_CONTENT_ROW_CLASS = 'border-b-0 [padding:10pt_16pt_12pt]';
const CHAPTER_LEAF_ROW_CLASS = 'grid grid-cols-[minmax(88pt,24%)_minmax(0,1fr)] items-stretch bg-surface border-b-0';
const CHAPTER_LEAF_TITLE_CLASS = 'grid min-w-0 items-center [padding:8pt_10pt] [border-right:var(--ef-chapter-row-border,none)]';
const CHAPTER_LEAF_CONTENT_CLASS = 'min-w-0 [padding:10pt_16pt_12pt] [&>:first-child]:mt-0 [&>:last-child]:mb-0';
const IMAGE_FIGURE_CLASS = 'block [margin:18px_0] [text-align:var(--ef-image-align,center)] [&_figcaption]:[margin-top:8px] [&_figcaption]:[font-family:var(--ef-image-caption-font,SimSun,serif)] [&_figcaption]:[font-size:var(--ef-image-caption-size,9pt)] [&_figcaption]:[text-align:var(--ef-image-caption-align,center)] [&_figcaption]:[font-weight:var(--ef-image-caption-weight,400)] [&_figcaption]:[font-style:var(--ef-image-caption-style,normal)]';
const IMAGE_PLACEHOLDER_CLASS = 'inline-grid h-[108px] max-w-full place-items-center rounded-lg border border-dashed border-brand-subtle bg-surface text-ink-secondary [width:var(--ef-image-max-width,90%)]';

const PREVIEW_HEADING_SHARED_CLASS = 'relative [display:var(--ef-heading-layout,block)]';
const PREVIEW_HEADING_BASE: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: '[font-family:var(--ef-h1-font,SimHei,sans-serif)] [font-size:var(--ef-h1-size,18pt)] [text-align:var(--ef-h1-align,center)] [color:var(--ef-h1-color,var(--yb-text))] [line-height:var(--ef-h1-line-height,1)] [font-weight:var(--ef-h1-weight,normal)]',
  2: '[font-family:var(--ef-h2-font,SimHei,sans-serif)] [font-size:var(--ef-h2-size,14pt)] [text-align:var(--ef-h2-align,justify)] [color:var(--ef-h2-color,var(--yb-text))] [line-height:var(--ef-h2-line-height,1)] [font-weight:var(--ef-h2-weight,normal)]',
  3: '[font-family:var(--ef-h3-font,SimHei,sans-serif)] [font-size:var(--ef-h3-size,12pt)] [text-align:var(--ef-h3-align,justify)] [color:var(--ef-h3-color,var(--yb-text))] [line-height:var(--ef-h3-line-height,1)] [font-weight:var(--ef-h3-weight,normal)]',
  4: '[font-family:var(--ef-h4-font,KaiTi,serif)] [font-size:var(--ef-h4-size,12pt)] [text-align:var(--ef-h4-align,justify)] [color:var(--ef-h4-color,var(--yb-text))] [line-height:var(--ef-h4-line-height,1)] [font-weight:var(--ef-h4-weight,normal)]',
  5: '[font-family:var(--ef-h5-font,SimHei,sans-serif)] [font-size:var(--ef-h5-size,12pt)] [text-align:var(--ef-h5-align,justify)] [color:var(--ef-h5-color,var(--yb-text))] [line-height:var(--ef-h5-line-height,1)] [font-weight:var(--ef-h5-weight,normal)]',
  6: '[font-family:var(--ef-h6-font,SimSun,serif)] [font-size:var(--ef-h6-size,12pt)] [text-align:var(--ef-h6-align,justify)] [color:var(--ef-h6-color,var(--yb-text))] [line-height:var(--ef-h6-line-height,1)] [font-weight:var(--ef-h6-weight,normal)]',
};
const PREVIEW_HEADING_SPACING: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: '[margin-top:var(--ef-h1-spacing-before,10pt)] [margin-bottom:var(--ef-h1-spacing-after,10pt)] [text-indent:var(--ef-h1-indent,0)]',
  2: '[margin-top:var(--ef-h2-spacing-before,10pt)] [margin-bottom:var(--ef-h2-spacing-after,10pt)] [text-indent:var(--ef-h2-indent,0)]',
  3: '[margin-top:var(--ef-h3-spacing-before,10pt)] [margin-bottom:var(--ef-h3-spacing-after,10pt)] [text-indent:var(--ef-h3-indent,0)]',
  4: '[margin-top:var(--ef-h4-spacing-before,5pt)] [margin-bottom:var(--ef-h4-spacing-after,5pt)] [text-indent:var(--ef-h4-indent,0)]',
  5: '[margin-top:var(--ef-h5-spacing-before,5pt)] [margin-bottom:var(--ef-h5-spacing-after,5pt)] [text-indent:var(--ef-h5-indent,0)]',
  6: '[margin-top:var(--ef-h6-spacing-before,0pt)] [margin-bottom:var(--ef-h6-spacing-after,0pt)] [text-indent:var(--ef-h6-indent,0)]',
};

const PREVIEW_CONTENT_CLASS = [
  '[&_p]:[font-family:var(--ef-body-font,SimSun,serif)]',
  '[&_p]:[font-size:var(--ef-body-size,12pt)]',
  '[&_p]:[text-align:var(--ef-body-align,justify)]',
  '[&_p]:[margin-top:var(--ef-body-spacing-before,0pt)]',
  '[&_p]:[margin-bottom:var(--ef-body-spacing-after,0pt)]',
  '[&_p]:[text-indent:var(--ef-body-indent,2em)]',
  '[&_p]:[line-height:var(--ef-body-line-height,1.5)]',
  '[&_ul]:[margin-top:var(--ef-body-spacing-before,0pt)]',
  '[&_ul]:[margin-bottom:var(--ef-body-spacing-after,0pt)]',
  '[&_ul]:[font-family:var(--ef-body-font,SimSun,serif)]',
  '[&_ul]:[font-size:var(--ef-body-size,12pt)]',
  '[&_ul]:[line-height:var(--ef-body-line-height,1.5)]',
  '[&_ul]:[padding-left:var(--ef-unordered-list-indent,var(--ef-list-indent,2em))]',
  '[&_ul]:list-none',
  '[&_ol]:[margin-top:var(--ef-body-spacing-before,0pt)]',
  '[&_ol]:[margin-bottom:var(--ef-body-spacing-after,0pt)]',
  '[&_ol]:[font-family:var(--ef-body-font,SimSun,serif)]',
  '[&_ol]:[font-size:var(--ef-body-size,12pt)]',
  '[&_ol]:[line-height:var(--ef-body-line-height,1.5)]',
  '[&_ol]:[padding-left:var(--ef-list-indent,2em)]',
  '[&_ol]:[counter-reset:ef-ordered-list]',
  '[&_ol]:list-none',
  '[&_li]:relative',
  '[&_li]:[margin:0_0_4pt]',
  '[&_li]:[text-align:var(--ef-body-align,justify)]',
  '[&_ol>li]:[counter-increment:ef-ordered-list]',
  '[&_ul>li::before]:absolute',
  '[&_ul>li::before]:[left:calc(var(--ef-unordered-list-indent,var(--ef-list-indent,2em))_*_-1)]',
  '[&_ul>li::before]:[display:var(--ef-unordered-list-marker-display,inline-block)]',
  '[&_ul>li::before]:[width:calc(var(--ef-unordered-list-indent,var(--ef-list-indent,2em))_-_0.25em)]',
  '[&_ul>li::before]:[font-family:var(--ef-unordered-list-marker-font,Symbol,Arial,sans-serif)]',
  '[&_ul>li::before]:[font-size:var(--ef-unordered-list-marker-size,0.9em)]',
  '[&_ul>li::before]:text-right',
  '[&_ul>li::before]:[text-indent:0]',
  "[&_ul>li::before]:[content:var(--ef-unordered-list-marker,'•')]",
  '[&_ol>li::before]:absolute',
  '[&_ol>li::before]:[left:calc(var(--ef-list-indent,2em)_*_-1)]',
  '[&_ol>li::before]:[width:calc(var(--ef-list-indent,2em)_-_0.25em)]',
  '[&_ol>li::before]:text-right',
  '[&_ol>li::before]:[text-indent:0]',
  "[&_ol>li::before]:[content:var(--ef-ordered-list-prefix,'')_counter(ef-ordered-list,var(--ef-ordered-list-counter-style,decimal))_var(--ef-ordered-list-suffix,'._')]",
  '[&_table]:[width:var(--ef-table-width,100%)]',
  '[&_table]:border-collapse',
  '[&_table]:[margin:12px_0]',
  '[&_th]:[padding:var(--ef-table-cell-padding,6pt)]',
  '[&_td]:[padding:var(--ef-table-cell-padding,6pt)]',
  '[&_th]:[border:var(--ef-table-border-width,1px)_solid_var(--ef-table-border-color,var(--yb-border))]',
  '[&_td]:[border:var(--ef-table-border-width,1px)_solid_var(--ef-table-border-color,var(--yb-border))]',
  '[&_th]:[font-family:var(--ef-table-header-font,SimHei,sans-serif)]',
  '[&_th]:[font-size:var(--ef-table-header-size,12pt)]',
  '[&_th]:[color:var(--ef-table-header-color,var(--yb-text))]',
  '[&_th]:[text-align:var(--ef-table-header-align,center)]',
  '[&_th]:[vertical-align:var(--ef-table-header-valign,top)]',
  '[&_th]:[background:var(--ef-table-header-background,var(--brand-subtle))]',
  '[&_th]:[font-weight:normal]',
  '[&_td]:[font-family:var(--ef-table-body-cell-font,SimSun,serif)]',
  '[&_td]:[font-size:var(--ef-table-body-cell-size,12pt)]',
  '[&_td]:[color:var(--ef-table-body-cell-color,var(--yb-text))]',
  '[&_td]:[text-align:var(--ef-table-body-cell-align,left)]',
  '[&_td]:[vertical-align:var(--ef-table-body-cell-valign,top)]',
  '[&_td]:[background:var(--ef-table-body-cell-background,var(--bg-surface))]',
  '[&_tbody_td:first-child]:[font-family:var(--ef-table-first-column-font,SimHei,sans-serif)]',
  '[&_tbody_td:first-child]:[font-size:var(--ef-table-first-column-size,12pt)]',
  '[&_tbody_td:first-child]:[color:var(--ef-table-first-column-color,var(--yb-text))]',
  '[&_tbody_td:first-child]:[text-align:var(--ef-table-first-column-align,left)]',
  '[&_tbody_td:first-child]:[vertical-align:var(--ef-table-first-column-valign,top)]',
  '[&_tbody_td:first-child]:[background:var(--ef-table-first-column-background,var(--bg-surface-subtle))]',
].join(' ');

function previewHeadingClass(level: 1 | 2 | 3 | 4 | 5 | 6) {
  return cn(PREVIEW_HEADING_BASE[level], PREVIEW_HEADING_SHARED_CLASS, PREVIEW_HEADING_SPACING[level]);
}

function previewLeafHeadingClass(level: 1 | 2 | 3 | 4 | 5 | 6) {
  return cn(PREVIEW_HEADING_BASE[level], PREVIEW_HEADING_SHARED_CLASS, 'm-0 p-0 border-0 bg-transparent [text-indent:0]');
}

interface ExportProgressState {
  open: boolean;
  running: boolean;
  progress: number;
  message: string;
  warnings: string[];
  mermaidCount: number;
  filePath?: string;
  error?: string;
}

const initialExportProgress: ExportProgressState = {
  open: false,
  running: false,
  progress: 0,
  message: '',
  warnings: [],
  mermaidCount: 0,
};

interface PreviewViewportSize {
  width: number;
  height: number;
}

interface PreviewBlock {
  id: string;
  content: ReactNode;
  startsNewPage?: boolean;
  fallbackHeight: number;
}

interface PreviewPaginationMetrics {
  bodyHeight: number;
  blockHeights: Record<string, number>;
}

const CSS_MM_TO_PX = 96 / 25.4;

function getPreviewPaperSize(config: ExportFormatConfig) {
  const dims = PAPER_DIMENSIONS[config.page.paper_size as PaperSize] || PAPER_DIMENSIONS.a4;
  const landscape = config.page.orientation === 'landscape';

  return {
    widthPx: (landscape ? dims.height : dims.width) * CSS_MM_TO_PX,
    heightPx: (landscape ? dims.width : dims.height) * CSS_MM_TO_PX,
  };
}

function arePreviewBlockHeightsEqual(left: Record<string, number>, right: Record<string, number>) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key]);
}

function collectLeafItems(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap((item) => item.children?.length ? collectLeafItems(item.children) : [item]);
}

function countMermaidDiagrams(content: string) {
  const mermaidBlocks = (String(content || '').match(/```mermaid[\s\S]*?```/gi) || []).length;
  const mermaidInkImages = (String(content || '').match(/https:\/\/mermaid\.ink\/img\//gi) || []).length;
  return mermaidBlocks + mermaidInkImages;
}

function countOutlineMermaidDiagrams(items: OutlineItem[]) {
  return collectLeafItems(items).reduce((sum, item) => sum + countMermaidDiagrams(item.content || ''), 0);
}

function hasGeneratedContent(items: OutlineItem[]) {
  return collectLeafItems(items).some((item) => String(item.content || '').trim());
}

function mergeFontOptions(...groups: Array<readonly string[]>): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];

  groups.forEach((group) => {
    group.forEach((font) => {
      const name = String(font || '').trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      merged.push(name);
    });
  });

  return merged;
}

function collectConfigFonts(config: ExportFormatConfig): string[] {
  return [
    config.page.header_font,
    config.page.footer_font,
    ...config.headings.map((heading) => heading.font),
    config.body_text.font,
    config.table.header_row.font,
    config.table.first_column.font,
    config.table.body_cell.font,
    config.image.caption_font,
  ].filter(Boolean);
}

interface FontPickerProps {
  id?: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}

function FontPicker({ id, value, options, onChange }: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [searchDirty, setSearchDirty] = useState(false);
  const filteredOptions = useMemo(() => {
    const query = value.trim().toLowerCase();
    if (!searchDirty || !query) return options;
    return options.filter((font) => font.toLowerCase().includes(query));
  }, [options, searchDirty, value]);

  const pickFont = (font: string) => {
    onChange(font);
    setSearchDirty(false);
    setOpen(false);
  };

  return (
    <div
      className="relative w-full"
      onBlur={(event) => {
        const nextFocus = event.relatedTarget;
        if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
          setOpen(false);
          setSearchDirty(false);
        }
      }}
    >
      <Input
        id={id}
        className="font-sans"
        type="text"
        value={value}
        onFocus={() => {
          setOpen(true);
          setSearchDirty(false);
        }}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setSearchDirty(true);
        }}
        placeholder="输入或选择字体"
        spellCheck={false}
        role="combobox"
        aria-expanded={open}
      />
      {open && (
        <div
          className="absolute inset-x-0 top-[calc(100%+6px)] z-[80] grid max-h-[280px] overflow-auto rounded-lg border border-line bg-surface p-1.5 shadow-md"
          role="listbox"
        >
          <div className="sticky -top-1.5 z-[1] border-b border-line bg-surface px-2.5 py-2 text-xs text-ink-secondary">
            {searchDirty ? `匹配 ${filteredOptions.length} 个字体` : `共 ${options.length} 个字体，输入可搜索`}
          </div>
          {filteredOptions.length > 0 ? filteredOptions.map((font) => (
            <button
              key={font}
              type="button"
              className={cn(
                'min-h-[34px] w-full rounded-[10px] border-0 px-2.5 py-2 text-left font-sans text-[13px] transition-colors',
                font === value ? FONT_OPTION_STATE.selected : FONT_OPTION_STATE.idle,
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                pickFont(font);
              }}
              role="option"
              aria-selected={font === value}
            >
              {font}
            </button>
          )) : <div className="px-2.5 py-3 text-[13px] text-ink-secondary">没有匹配字体</div>}
        </div>
      )}
    </div>
  );
}

interface FieldWrapperProps {
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
}

function InputField({
  label,
  hint,
  className,
  controlClassName,
  ...props
}: FieldWrapperProps & Omit<InputProps, 'className'> & { controlClassName?: string }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id} className={className}>
      <Input id={id} className={controlClassName} {...props} />
    </Field>
  );
}

function SelectField({
  label,
  hint,
  className,
  children,
  ...props
}: FieldWrapperProps & Omit<SelectProps, 'className'>) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id} className={className}>
      <Select id={id} {...props}>{children}</Select>
    </Field>
  );
}

function FontPickerField({
  label,
  hint,
  className,
  ...props
}: FieldWrapperProps & FontPickerProps) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id} className={className}>
      <FontPicker id={id} {...props} />
    </Field>
  );
}

function SwitchControl({
  id,
  checked,
  onChange,
  'aria-label': ariaLabel,
}: {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  'aria-label'?: string;
}) {
  return (
    <label className="relative inline-flex h-[34px] w-[58px] shrink-0 cursor-pointer items-center">
      <input
        id={id}
        type="checkbox"
        className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-label={ariaLabel}
      />
      <span className="block h-[34px] w-[58px] rounded-full border border-line-strong bg-brand-subtle p-[3px] shadow-sm transition-colors peer-checked:border-brand/35 peer-checked:bg-surface peer-checked:[&>span]:translate-x-[24px] peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-[3px] peer-focus-visible:outline-brand-subtle">
        <span className="block h-[26px] w-[26px] rounded-full bg-surface shadow-sm transition-transform duration-[180ms]" />
      </span>
    </label>
  );
}

function SwitchField({
  label,
  hint,
  checked,
  onChange,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn('flex items-center justify-between gap-4 rounded-lg border border-line bg-surface-subtle px-4 py-3', className)}>
      <div className="grid min-w-0 gap-1">
        <label htmlFor={id} className="text-[13px] font-medium text-ink">{label}</label>
        {hint ? <span className="text-xs leading-[1.6] text-ink-secondary">{hint}</span> : null}
      </div>
      <SwitchControl id={id} checked={checked} onChange={onChange} />
    </div>
  );
}

function InlineSwitchField({
  label,
  checked,
  onChange,
  className,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} className={className}>
      <div className="flex h-9 items-center">
        <SwitchControl id={id} checked={checked} onChange={onChange} />
      </div>
    </Field>
  );
}

function SectionHeading({ title }: { title: string }) {
  return (
    <CardHeader
      title={(
        <span className="flex items-center gap-3">
          <span className="h-5 w-1 shrink-0 rounded-full bg-brand" />
          <span>{title}</span>
        </span>
      )}
    />
  );
}

function headingNumberExample(index: number, heading: HeadingStyleConfig): string {
  const sampleIds = ['1', '1.1', '1.1.1', '1.1.1.1', '1.1.1.1.1', '1.1.1.1.1.1'];
  return formatOutlineNumber(sampleIds[index] || '1', heading);
}

function headingPreviewTitle(config: ExportFormatConfig, level: number, id: string, title: string) {
  const heading = config.headings[level - 1];
  return formatOutlineTitle(id, title, heading);
}

function createDefaultExportFormat(): ExportFormatConfig {
  return {
    template_name: DEFAULT_EXPORT_FORMAT.template_name,
    page: { ...DEFAULT_EXPORT_FORMAT.page },
    heading_level1_page_break_before: DEFAULT_EXPORT_FORMAT.heading_level1_page_break_before,
    heading_border: { ...DEFAULT_EXPORT_FORMAT.heading_border, level_cell_colors: [...DEFAULT_EXPORT_FORMAT.heading_border.level_cell_colors] },
    headings: DEFAULT_EXPORT_FORMAT.headings.map((heading) => ({ ...heading })),
    body_text: { ...DEFAULT_EXPORT_FORMAT.body_text },
    table: {
      border_width: DEFAULT_EXPORT_FORMAT.table.border_width,
      border_color: DEFAULT_EXPORT_FORMAT.table.border_color,
      cell_padding_pt: DEFAULT_EXPORT_FORMAT.table.cell_padding_pt,
      full_width: DEFAULT_EXPORT_FORMAT.table.full_width,
      caption_font: DEFAULT_EXPORT_FORMAT.table.caption_font,
      caption_size: DEFAULT_EXPORT_FORMAT.table.caption_size,
      caption_alignment: DEFAULT_EXPORT_FORMAT.table.caption_alignment,
      caption_bold: DEFAULT_EXPORT_FORMAT.table.caption_bold,
      caption_italic: DEFAULT_EXPORT_FORMAT.table.caption_italic,
      header_row: { ...DEFAULT_EXPORT_FORMAT.table.header_row },
      first_column: { ...DEFAULT_EXPORT_FORMAT.table.first_column },
      body_cell: { ...DEFAULT_EXPORT_FORMAT.table.body_cell },
    },
    image: { ...DEFAULT_EXPORT_FORMAT.image },
  };
}

function withExportFormatDefaults(source: ExportFormatConfig): ExportFormatConfig {
  const defaults = createDefaultExportFormat();
  return {
    ...defaults,
    ...source,
    page: { ...defaults.page, ...source.page },
    heading_border: {
      ...defaults.heading_border,
      ...source.heading_border,
      level_cell_colors: defaults.heading_border.level_cell_colors.map((color, index) => source.heading_border?.level_cell_colors?.[index] || color),
    },
    headings: defaults.headings.map((heading, index) => ({ ...heading, ...(source.headings?.[index] || {}) })),
    body_text: { ...defaults.body_text, ...source.body_text },
    table: {
      ...defaults.table,
      ...source.table,
      header_row: { ...defaults.table.header_row, ...source.table?.header_row },
      first_column: { ...defaults.table.first_column, ...source.table?.first_column },
      body_cell: { ...defaults.table.body_cell, ...source.table?.body_cell },
    },
    image: { ...defaults.image, ...source.image },
  };
}

function ExportFormatPage({ mode = 'create', templateId = null, onBack }: ExportFormatPageProps) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  // admin 新建模板默认共享；编辑模式的共享状态由"我的模板"页管理（单写入口）。
  const [isShared, setIsShared] = useState(true);
  const [activeTab, setActiveTab] = useState<TemplateTab>('quick');
  const [config, setConfig] = useState<ExportFormatConfig>(() => createDefaultExportFormat());
  const [savedConfig, setSavedConfig] = useState<ExportFormatConfig | null>(null);
  const [currentTemplateId, setCurrentTemplateId] = useState<string | null>(templateId);
  const [selectedLayoutPresetId, setSelectedLayoutPresetId] = useState('');
  const [selectedThemePresetId, setSelectedThemePresetId] = useState('');
  const [expandedHeadings, setExpandedHeadings] = useState<Set<number>>(new Set([0, 1]));
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [exportProgress, setExportProgress] = useState<ExportProgressState>(initialExportProgress);
  const [previewFullscreenOpen, setPreviewFullscreenOpen] = useState(false);
  const [systemFonts, setSystemFonts] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const fonts = await window.yibiao?.systemFonts?.list?.();
        if (!cancelled && Array.isArray(fonts)) {
          setSystemFonts(fonts);
        }
      } catch (error) {
        console.warn('[export-format] 系统字体读取失败', error);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoaded(false);
      setLoadError('');
      try {
        if (mode === 'edit') {
          if (!templateId) {
            throw new Error('缺少要编辑的模板');
          }
          const template = await window.yibiao?.templates.get(templateId);
          if (!template) {
            throw new Error('模板不存在或已被删除');
          }
          if (cancelled) return;
          const nextConfig = withExportFormatDefaults(template.config);
          setCurrentTemplateId(template.template_id);
          setConfig(nextConfig);
          setSavedConfig(nextConfig);
          setSelectedLayoutPresetId('');
          setSelectedThemePresetId('');
          return;
        }

        const defaultConfig = createDefaultExportFormat();
        if (cancelled) return;
        setCurrentTemplateId(null);
        setConfig(defaultConfig);
        setSavedConfig(null);
        setSelectedLayoutPresetId('');
        setSelectedThemePresetId('');
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : '未知错误';
        setLoadError(message);
        showToast(`加载模板失败：${message}`, 'error');
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [mode, showToast, templateId]);

  const isDirty = useMemo(() => !savedConfig || JSON.stringify(config) !== JSON.stringify(savedConfig), [config, savedConfig]);
  const previewStyle = useMemo<CSSProperties>(() => buildExportFormatCssVars(config), [config]);
  const fontOptions = useMemo(() => mergeFontOptions(FONT_OPTIONS, collectConfigFonts(config), systemFonts), [config, systemFonts]);

  const updateTemplate = useCallback((updates: Partial<ExportFormatConfig>) => {
    setConfig((prev) => ({ ...prev, ...updates }));
  }, []);

  const updatePage = useCallback((updates: Partial<PageSetupConfig>) => {
    setConfig((prev) => ({ ...prev, page: { ...prev.page, ...updates } }));
  }, []);

  const handleApplyHeaderFooterStyle = useCallback((style: HeaderFooterStyle) => {
    setConfig((prev) => {
      const previousBandTextColor = resolveChromeColors(prev.page).onAccent;
      const page: PageSetupConfig = {
        ...prev.page,
        header_footer_style: style,
        header_enabled: true,
        footer_enabled: true,
        page_number_enabled: true,
      };
      // 换样式就是换一套装饰结构：高度和文字位置整组回到新样式的默认值。
      Object.assign(page, resolveChromeGeometryDefaults(page as unknown as Record<string, unknown>));
      const footerColor = style === 'band'
        ? resolveChromeColors(page).onAccent
        : prev.page.header_footer_style === 'band' && prev.page.footer_color.toLowerCase() === previousBandTextColor
          ? DEFAULT_EXPORT_FORMAT.page.footer_color
          : prev.page.footer_color;
      const next = { ...prev, page: { ...page, footer_color: footerColor } };
      return selectedThemePresetId ? applyExportThemePreset(next, selectedThemePresetId) : next;
    });
  }, [selectedThemePresetId]);

  const updateHeading = useCallback((index: number, updates: Partial<HeadingStyleConfig>) => {
    setConfig((prev) => ({
      ...prev,
      headings: prev.headings.map((heading, headingIndex) => headingIndex === index ? { ...heading, ...updates } : heading),
    }));
  }, []);

  const updateHeadingBorder = useCallback((updates: Partial<HeadingBorderConfig>) => {
    setConfig((prev) => {
      const next = {
        ...prev,
        heading_border: { ...prev.heading_border, ...updates },
      };

      if (typeof updates.enabled === 'boolean' && selectedThemePresetId) {
        return applyExportThemePreset(next, selectedThemePresetId);
      }

      return next;
    });
  }, [selectedThemePresetId]);

  const updateHeadingBorderCellColor = useCallback((index: number, value: string) => {
    setConfig((prev) => {
      const levelCellColors = DEFAULT_EXPORT_FORMAT.heading_border.level_cell_colors.map((color, colorIndex) => prev.heading_border.level_cell_colors[colorIndex] || color);
      levelCellColors[index] = value;
      return {
        ...prev,
        heading_border: { ...prev.heading_border, level_cell_colors: levelCellColors },
      };
    });
  }, []);

  const updateBodyText = useCallback((updates: Partial<BodyTextStyleConfig>) => {
    setConfig((prev) => ({ ...prev, body_text: { ...prev.body_text, ...updates } }));
  }, []);

  const updateTable = useCallback((updates: Partial<TableStyleConfig>) => {
    setConfig((prev) => ({ ...prev, table: { ...prev.table, ...updates } }));
  }, []);

  const updateTableCell = useCallback((cellKey: TableCellStyleKey, updates: Partial<TableCellStyleConfig>) => {
    setConfig((prev) => ({
      ...prev,
      table: {
        ...prev.table,
        [cellKey]: { ...prev.table[cellKey], ...updates },
      },
    }));
  }, []);

  const updateImage = useCallback((updates: Partial<ImageStyleConfig>) => {
    setConfig((prev) => ({ ...prev, image: { ...prev.image, ...updates } }));
  }, []);

  const handleSave = useCallback(async () => {
    const templateName = config.template_name.trim();
    if (!templateName) {
      showToast('请先填写模板名称', 'info');
      return;
    }

    try {
      const nextConfig = templateName === config.template_name ? config : { ...config, template_name: templateName };
      const template = currentTemplateId
        ? await window.yibiao?.templates.update(currentTemplateId, nextConfig)
        : await window.yibiao?.templates.create(nextConfig, isAdmin ? isShared : undefined);
      if (!template) {
        throw new Error('模板保存失败');
      }
      setCurrentTemplateId(template.template_id);
      setConfig(template.config);
      setSavedConfig(template.config);
      showToast(currentTemplateId ? '模板已保存' : '模板已创建', 'success');
    } catch (error) {
      showToast(`保存失败：${error instanceof Error ? error.message : '未知错误'}`, 'error');
    }
  }, [config, currentTemplateId, showToast, isAdmin, isShared]);

  const handleResetDefault = useCallback(() => {
    if (selectedLayoutPresetId || selectedThemePresetId) {
      setConfig((prev) => {
        const withLayout = selectedLayoutPresetId ? applyExportLayoutPreset(prev, selectedLayoutPresetId) : prev;
        return selectedThemePresetId ? applyExportThemePreset(withLayout, selectedThemePresetId) : withLayout;
      });
      showToast('已恢复当前预设样式，保存后生效', 'info');
      return;
    }

    setConfig(createDefaultExportFormat());
    showToast('已恢复默认模版设置，保存后生效', 'info');
  }, [selectedLayoutPresetId, selectedThemePresetId, showToast]);

  const handleApplyLayoutPreset = useCallback((presetId: string) => {
    if (!presetId) return;
    const preset = EXPORT_LAYOUT_PRESETS.find((item) => item.id === presetId);
    setSelectedLayoutPresetId(presetId);
    setConfig((prev) => {
      const withLayout = applyExportLayoutPreset(prev, presetId);
      return selectedThemePresetId ? applyExportThemePreset(withLayout, selectedThemePresetId) : withLayout;
    });
    showToast(`已应用版面预设：${preset?.label || '未命名预设'}，保存后生效`, 'success');
  }, [selectedThemePresetId, showToast]);

  const handleApplyThemePreset = useCallback((presetId: string) => {
    if (!presetId) return;
    const preset = EXPORT_THEME_PRESETS.find((item) => item.id === presetId);
    setSelectedThemePresetId(presetId);
    setConfig((prev) => applyExportThemePreset(prev, presetId));
    showToast(`已应用主题预设：${preset?.label || '未命名预设'}，保存后生效`, 'success');
  }, [showToast]);

  const handleExportTest = useCallback(async () => {
    let unsubscribe: (() => void) | undefined;

    try {
      const technicalPlan = await window.yibiao?.technicalPlan.loadState();
      const outlineData = technicalPlan?.outlineData;
      const outline = outlineData?.outline || [];
      if (!hasGeneratedContent(outline)) {
        showToast('无已完成标书', 'info');
        return;
      }

      const requestId = `template-export-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const mermaidCount = countOutlineMermaidDiagrams(outline);
      setExportProgress({
        open: true,
        running: true,
        progress: 2,
        message: mermaidCount
          ? `检测到 ${mermaidCount} 张 Mermaid 图，导出时会转换为 Word 图片，可能需要稍等。`
          : '正在使用当前模板导出测试 Word。',
        warnings: [],
        mermaidCount,
      });

      unsubscribe = window.yibiao?.export.onWordExportProgress((event: WordExportProgressEvent) => {
        if (event.requestId && event.requestId !== requestId) {
          return;
        }

        setExportProgress((prev) => ({
          ...prev,
          open: true,
          running: event.phase === 'running',
          progress: event.progress,
          message: event.message,
          warnings: event.warnings || prev.warnings,
          error: event.phase === 'error' ? event.message : undefined,
        }));
      });

      const result = await window.yibiao?.export.exportWord({
        requestId,
        project_name: outlineData?.project_name,
        outline,
        export_format: config,
      });
      if (result?.canceled) {
        setExportProgress(initialExportProgress);
        showToast('已取消导出', 'info');
        return;
      }

      setExportProgress((prev) => ({
        ...prev,
        open: true,
        running: false,
        progress: 100,
        message: result?.message || 'Word 已导出，请打开文档核对版式。',
        warnings: result?.warnings || prev.warnings,
        filePath: result?.path,
      }));
      showToast(result?.message || 'Word 已导出', result?.warnings?.length ? 'info' : 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '导出测试失败';
      setExportProgress((prev) => ({
        ...prev,
        open: true,
        running: false,
        progress: 100,
        message,
        error: message,
      }));
      showToast(message, 'error');
    } finally {
      unsubscribe?.();
    }
  }, [config, showToast]);

  const handleOpenExportedFile = useCallback(async () => {
    if (!exportProgress.filePath) return;

    try {
      await window.yibiao?.export.openFile(exportProgress.filePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : '打开文件失败';
      showToast(message, 'error');
    }
  }, [exportProgress.filePath, showToast]);

  const toggleHeading = useCallback((index: number) => {
    setExpandedHeadings((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const resetToolbarGroup: WorkflowActionGroup = {
    id: 'template-reset',
    actions: [
      { id: 'reset-default', label: '重置默认', variant: 'danger', tooltip: selectedLayoutPresetId || selectedThemePresetId ? '恢复当前预设样式，保存后生效' : '恢复默认模版设置，保存后生效', onClick: handleResetDefault },
    ],
  };
  const exportTestToolbarGroup: WorkflowActionGroup = {
    id: 'template-export-test',
    actions: [
      { id: 'export-test', label: '导出测试', variant: 'warning', disabled: exportProgress.running, onClick: () => { void handleExportTest(); } },
    ],
  };
  const previewToolbarGroup: WorkflowActionGroup = {
    id: 'template-preview',
    actions: [
      { id: 'fullscreen-preview', label: '全屏预览', variant: 'success', tooltip: '放大右侧模板预览', onClick: () => setPreviewFullscreenOpen(true) },
    ],
  };
  const saveToolbarGroups: WorkflowActionGroup[] = isDirty
    ? [
        {
          id: 'template-save-state',
          actions: [
            { id: 'save-indicator', label: '未保存', variant: 'ghost', disabled: true, onClick: () => {} },
          ],
        },
        {
          id: 'template-save',
          actions: [
            { id: 'save', label: '保存配置', variant: 'primary', onClick: handleSave },
          ],
        },
      ]
    : [
        {
          id: 'template-saved',
          actions: [
            { id: 'saved-indicator', label: '已保存', variant: 'ghost', disabled: true, onClick: () => {} },
          ],
        },
      ];
  const navigationToolbarGroup: WorkflowActionGroup | null = onBack
    ? {
        id: 'template-navigation',
        actions: [
          { id: 'back', label: '返回我的模板', variant: 'secondary', onClick: onBack },
        ],
      }
    : null;
  const toolbarGroups: WorkflowActionGroup[] = [
    ...(navigationToolbarGroup ? [navigationToolbarGroup] : []),
    previewToolbarGroup,
    resetToolbarGroup,
    exportTestToolbarGroup,
    ...saveToolbarGroups,
  ];

  const renderQuickSettings = () => (
    <>
      <SectionHeading title="快捷设置" />
      <div className={SETTINGS_GRID}>
        <SelectField
          label="版面预设"
          hint="快捷设置所有版面包括纸张、边距、标题、正文等"
          value={selectedLayoutPresetId}
          onChange={(event) => handleApplyLayoutPreset(event.target.value)}
          className="col-span-full"
        >
          <option value="" disabled>选择版面预设</option>
          {EXPORT_LAYOUT_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
        </SelectField>
        <SelectField
          label="主题预设"
          hint="未开启章节页框时只应用表格颜色；开启章节页框后同步应用标题、页框、页眉页脚和表格颜色。"
          value={selectedThemePresetId}
          onChange={(event) => handleApplyThemePreset(event.target.value)}
          className="col-span-full"
        >
          <option value="" disabled>选择主题预设</option>
          {EXPORT_THEME_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
        </SelectField>
        <div className="col-span-full grid gap-3">
          <div className="grid gap-1">
            <strong className="text-[15px] font-semibold text-ink">主题色展示</strong>
            <span className="text-xs leading-[1.6] text-ink-secondary">主题只覆盖颜色；章节页框关闭时仅表格使用主题色。</span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
            {EXPORT_THEME_PRESETS.map((preset) => (
              <div key={preset.id} className="flex min-h-[132px] flex-col gap-1.5 rounded-lg bg-brand-subtle p-4 text-left">
                <strong className="text-base text-ink">{preset.label}</strong>
                <span className="text-[13px] leading-[1.5] text-ink-secondary">{preset.description}</span>
                <div className="mt-auto flex items-center gap-1.5" aria-hidden="true">
                  {preset.swatches.map((color) => (
                    <span key={color} className="h-[22px] w-[22px] rounded-full border border-line" style={{ background: color }} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );

  const renderLayoutSettings = () => {
    const headerFooterStyle = resolveHeaderFooterStyle(config.page.header_footer_style);
    const usesChromeBarColor = headerFooterStyle === 'band' || headerFooterStyle === 'footer-badge' || isHtmlHeaderFooterStyle(headerFooterStyle);
    return (
      <>
        <SectionHeading title="布局设置" />
        <div className={SETTINGS_GRID}>
          <InputField
            label="模板名称"
            value={config.template_name}
            onChange={(event) => updateTemplate({ template_name: event.target.value })}
          />
          {isAdmin && mode !== 'edit' ? (
            <SwitchField
              label="设为共享模板"
              hint="共享后全员可在导出时选用"
              checked={isShared}
              onChange={(checked) => setIsShared(checked)}
            />
          ) : null}
          <SelectField
            label="纸张"
            value={config.page.paper_size}
            onChange={(event) => updatePage({ paper_size: event.target.value as PaperSize })}
          >
            {PAPER_SIZES.map((paper) => <option key={paper.value} value={paper.value}>{paper.label} - {paper.detail}</option>)}
          </SelectField>
          <SelectField
            label="方向"
            value={config.page.orientation}
            onChange={(event) => updatePage({ orientation: event.target.value as 'portrait' | 'landscape' })}
          >
            <option value="portrait">纵向</option>
            <option value="landscape">横向</option>
          </SelectField>
          <SwitchField
            label="横向双栏排版"
            hint="仅 A4/A3 等横向页面生效，系统 A3 预设默认开启"
            checked={config.page.two_column}
            onChange={(checked) => updatePage({ two_column: checked })}
            className="col-span-full"
          />
          <Field label="页边距" hint="上 / 右 / 下 / 左（厘米）" className="col-span-full">
            <div className="grid grid-cols-2 gap-2 min-[480px]:grid-cols-4">
              <Input type="number" min={0} max={10} step={0.1} value={config.page.margin_top_cm} onChange={(event) => updatePage({ margin_top_cm: Number(event.target.value) })} placeholder="上" aria-label="上边距" />
              <Input type="number" min={0} max={10} step={0.1} value={config.page.margin_right_cm} onChange={(event) => updatePage({ margin_right_cm: Number(event.target.value) })} placeholder="右" aria-label="右边距" />
              <Input type="number" min={0} max={10} step={0.1} value={config.page.margin_bottom_cm} onChange={(event) => updatePage({ margin_bottom_cm: Number(event.target.value) })} placeholder="下" aria-label="下边距" />
              <Input type="number" min={0} max={10} step={0.1} value={config.page.margin_left_cm} onChange={(event) => updatePage({ margin_left_cm: Number(event.target.value) })} placeholder="左" aria-label="左边距" />
            </div>
          </Field>
          <Field label="页眉页脚样式" hint="点选纸面结构，颜色由下方色条浅底与强调色控制。" className="col-span-full">
            <HeaderFooterStylePicker
              value={headerFooterStyle}
              bar={config.page.chrome_bar_color}
              accent={config.page.chrome_accent_color}
              onChange={handleApplyHeaderFooterStyle}
            />
          </Field>
          {isDecorativeHeaderFooterStyle(headerFooterStyle) && (
            <>
              {usesChromeBarColor && (
                <InputField
                  type="color"
                  label="色条浅底"
                  controlClassName={COLOR_INPUT_CLASS}
                  value={config.page.chrome_bar_color}
                  onChange={(event) => updatePage({ chrome_bar_color: event.target.value })}
                />
              )}
              <InputField
                type="color"
                label="强调色"
                controlClassName={COLOR_INPUT_CLASS}
                value={config.page.chrome_accent_color}
                onChange={(event) => updatePage({ chrome_accent_color: event.target.value })}
              />
            </>
          )}
          <SwitchField
            label="页眉"
            checked={config.page.header_enabled}
            onChange={(checked) => updatePage({ header_enabled: checked })}
          />
          {config.page.header_enabled && (
            <>
              <InputField
                label="页眉文本"
                value={config.page.header_text}
                onChange={(event) => updatePage({ header_text: event.target.value })}
              />
              {headerFooterStyle === 'band' && (
                <InputField
                  label="左侧短标记"
                  hint="最多 4 个字，可空"
                  type="text"
                  maxLength={4}
                  value={config.page.header_badge_text}
                  onChange={(event) => updatePage({ header_badge_text: event.target.value.slice(0, 4) })}
                />
              )}
              <FontPickerField
                label="页眉字体"
                value={config.page.header_font}
                options={fontOptions}
                onChange={(font) => updatePage({ header_font: font })}
              />
              <SelectField
                label="页眉字号"
                value={config.page.header_size}
                onChange={(event) => updatePage({ header_size: event.target.value })}
              >
                {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
              </SelectField>
              {!isDecorativeHeaderFooterStyle(headerFooterStyle) && (
                <SelectField
                  label="页眉对齐方式"
                  value={config.page.header_alignment}
                  onChange={(event) => updatePage({ header_alignment: event.target.value })}
                >
                  {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
                </SelectField>
              )}
              {usesHeaderTextColor(headerFooterStyle) && (
                <InputField
                  type="color"
                  label="页眉颜色"
                  controlClassName={COLOR_INPUT_CLASS}
                  value={config.page.header_color}
                  onChange={(event) => updatePage({ header_color: event.target.value })}
                />
              )}
              {/* 高度和文字位置只对装饰样式有意义：plain 的页眉文字走 Word 普通段落，
                  没有装饰带也没有浮动文本框，这两组量都没有落点。 */}
              {isDecorativeHeaderFooterStyle(headerFooterStyle) && (
                <>
                  <InputField
                    label="页眉装饰带高度"
                    hint="单位：厘米，0 表示跟随样式默认"
                    type="number"
                    min={HEADER_CHROME_HEIGHT_RANGE_CM.min}
                    max={HEADER_CHROME_HEIGHT_RANGE_CM.max}
                    step={0.05}
                    value={config.page.header_chrome_height_cm ?? 0}
                    onChange={(event) => updatePage({ header_chrome_height_cm: Number(event.target.value) })}
                  />
                  <InputField
                    label="页眉文字上边距"
                    hint="文字区距装饰带上沿，单位：厘米"
                    type="number"
                    min={0}
                    max={HEADER_CHROME_HEIGHT_RANGE_CM.max}
                    step={0.05}
                    value={config.page.header_text_top_cm ?? 0}
                    onChange={(event) => updatePage({ header_text_top_cm: Number(event.target.value) })}
                  />
                  <InputField
                    label="页眉文字左边距"
                    hint="文字区距纸张左沿，单位：厘米"
                    type="number"
                    min={0}
                    max={20}
                    step={0.05}
                    value={config.page.header_text_left_cm ?? 0}
                    onChange={(event) => updatePage({ header_text_left_cm: Number(event.target.value) })}
                  />
                </>
              )}
            </>
          )}
          <SwitchField
            label="页脚"
            checked={config.page.footer_enabled}
            onChange={(checked) => updatePage({ footer_enabled: checked })}
          />
          {config.page.footer_enabled && (
            <>
              <InputField
                label="页脚文本"
                value={config.page.footer_text}
                onChange={(event) => updatePage({ footer_text: event.target.value })}
              />
              <FontPickerField
                label="页脚字体"
                value={config.page.footer_font}
                options={fontOptions}
                onChange={(font) => updatePage({ footer_font: font })}
              />
              <SelectField
                label="页脚字号"
                value={config.page.footer_size}
                onChange={(event) => updatePage({ footer_size: event.target.value })}
              >
                {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
              </SelectField>
              {!isDecorativeHeaderFooterStyle(headerFooterStyle) && (
                <SelectField
                  label="页脚对齐方式"
                  value={config.page.footer_alignment}
                  onChange={(event) => updatePage({ footer_alignment: event.target.value })}
                >
                  {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
                </SelectField>
              )}
              {usesHeaderTextColor(headerFooterStyle) && (
                <InputField
                  type="color"
                  label="页脚颜色"
                  controlClassName={COLOR_INPUT_CLASS}
                  value={config.page.footer_color}
                  onChange={(event) => updatePage({ footer_color: event.target.value })}
                />
              )}
            </>
          )}
          {(config.page.footer_enabled || config.page.page_number_enabled) && (
            <>
              <InputField
                label="距底边距离"
                hint="页脚或页码距页面底边，单位：厘米"
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={config.page.footer_distance_cm}
                onChange={(event) => updatePage({ footer_distance_cm: Number(event.target.value) })}
              />
              {isDecorativeHeaderFooterStyle(headerFooterStyle) && (
                <>
                  <InputField
                    label="页脚装饰带高度"
                    hint="单位：厘米，0 表示跟随样式默认"
                    type="number"
                    min={FOOTER_CHROME_HEIGHT_RANGE_CM.min}
                    max={FOOTER_CHROME_HEIGHT_RANGE_CM.max}
                    step={0.05}
                    value={config.page.footer_chrome_height_cm ?? 0}
                    onChange={(event) => updatePage({ footer_chrome_height_cm: Number(event.target.value) })}
                  />
                  <InputField
                    label="页脚文字上边距"
                    hint="文字区距装饰带上沿，单位：厘米"
                    type="number"
                    min={0}
                    max={FOOTER_CHROME_HEIGHT_RANGE_CM.max}
                    step={0.05}
                    value={config.page.footer_text_top_cm ?? 0}
                    onChange={(event) => updatePage({ footer_text_top_cm: Number(event.target.value) })}
                  />
                  <InputField
                    label="页脚文字左边距"
                    hint="文字区距纸张左沿；页码格右锚定，不跟随"
                    type="number"
                    min={0}
                    max={20}
                    step={0.05}
                    value={config.page.footer_text_left_cm ?? 0}
                    onChange={(event) => updatePage({ footer_text_left_cm: Number(event.target.value) })}
                  />
                </>
              )}
            </>
          )}
          <SwitchField
            label="页码"
            hint="是否启用页码显示"
            checked={config.page.page_number_enabled}
            onChange={(checked) => updatePage({ page_number_enabled: checked })}
          />
          {config.page.page_number_enabled && (
            <>
              <InputField
                label="页码格式"
                hint="使用 {page} 表示当前页码"
                value={config.page.page_number_format}
                onChange={(event) => updatePage({ page_number_format: event.target.value })}
              />
              <InputField
                label="页码起始值"
                type="number"
                min={1}
                max={9999}
                step={1}
                value={config.page.page_number_start}
                onChange={(event) => updatePage({ page_number_start: Number(event.target.value) })}
              />
              <SelectField
                label="页码补零"
                value={config.page.page_number_pad}
                onChange={(event) => updatePage({ page_number_pad: Number(event.target.value) as PageNumberPad })}
              >
                {PAGE_NUMBER_PAD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </SelectField>
            </>
          )}
        </div>
      </>
    );
  };

  const renderHeadingSettings = () => (
    <>
      <SectionHeading title="标题样式" />
      <div className={SETTINGS_GRID}>
        <SwitchField
          label="一级标题另起页"
          checked={config.heading_level1_page_break_before}
          onChange={(checked) => updateTemplate({ heading_level1_page_break_before: checked })}
        />
        <SwitchField
          label="章节页框"
          hint="会导致导航窗格失效"
          checked={config.heading_border.enabled}
          onChange={(checked) => updateHeadingBorder({ enabled: checked })}
        />
        {config.heading_border.enabled && (
          <>
            <SwitchField
              label="最小标题居左"
              hint="最小标题不显示序号，固定在内容左侧"
              checked={config.heading_border.min_heading_left_enabled}
              onChange={(checked) => updateHeadingBorder({ min_heading_left_enabled: checked })}
            />
            <InputField
              type="color"
              label="页框颜色"
              controlClassName={COLOR_INPUT_CLASS}
              value={config.heading_border.border_color}
              onChange={(event) => updateHeadingBorder({ border_color: event.target.value })}
            />
            <Field
              label="标题单元格颜色"
              hint="仅作用于章节页框内对应级别标题所在的表格单元格。"
              className="col-span-full"
            >
              <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5">
                {HEADING_LEVEL_LABELS.map((label, index) => (
                  <label key={label} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-line bg-brand-subtle px-3 py-2.5">
                    <span className="text-[13px] text-ink-secondary">{label}</span>
                    <Input
                      type="color"
                      className="h-[34px] w-[46px] shrink-0 cursor-pointer rounded-lg p-1"
                      value={config.heading_border.level_cell_colors[index] || DEFAULT_EXPORT_FORMAT.heading_border.level_cell_colors[index]}
                      onChange={(event) => updateHeadingBorderCellColor(index, event.target.value)}
                    />
                  </label>
                ))}
              </div>
            </Field>
          </>
        )}
        <details className="group col-span-full overflow-hidden rounded-lg border border-brand-subtle bg-surface text-ink">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
            <span className="grid min-w-0 gap-1.5">
              <strong className="text-sm font-bold text-brand">自定义编号说明</strong>
              <span className="text-[13px] leading-[1.7] text-ink-secondary">
                选择“自定义”后，可用 <code className={NOTE_CODE}>{'{zh}'}</code>、<code className={NOTE_CODE}>{'{num}'}</code>、<code className={NOTE_CODE}>{'{tail2}'}</code> 等占位符组合标题编号。
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand-subtle bg-surface px-2.5 py-1.5 text-xs font-bold text-brand">
              <span className="group-open:hidden">展开用法</span>
              <span className="hidden group-open:inline">收起说明</span>
              <span className="transition-transform group-open:rotate-90">▸</span>
            </span>
          </summary>
          <div className="grid gap-3.5 border-t border-brand-subtle px-4 pb-4">
            <div className="grid gap-2.5 pt-3.5">
              <span className="w-fit rounded-full border border-brand-subtle bg-surface px-2 py-0.5 text-xs font-bold text-brand">怎么填写</span>
              <p className="m-0 text-[13px] leading-[1.8] text-ink-secondary">在每个标题卡片中，把“编号格式”设为“自定义”，再在“自定义格式”输入下面这些模板。</p>
            </div>
            <div className="grid gap-2.5 pt-3.5">
              <span className="w-fit rounded-full border border-brand-subtle bg-surface px-2 py-0.5 text-xs font-bold text-brand">占位符</span>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-2">
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{zh}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级中文数字，如 一、二</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{num}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级数字，如 1、2</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{full}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">完整编号，如 1.2.3</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">保留旧规则，三级起局部编号</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail1}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从一级开始，等同完整编号</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail2}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从二级开始，到当前级结束</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail3}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从三级开始，到当前级结束</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail4}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从四级开始，到当前级结束</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail5}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从五级开始，到当前级结束</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail6}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">从六级开始，只保留六级编号</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{circled}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级圆圈数字，如 ①、②</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{alpha}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级小写字母，如 a、b</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{ROMAN}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级大写罗马数字，如 I、II</small></span>
              </div>
            </div>
            <div className="grid gap-2.5 pt-3.5">
              <span className="w-fit rounded-full border border-brand-subtle bg-surface px-2 py-0.5 text-xs font-bold text-brand">常见配置示例</span>
              <div className="grid gap-2">
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>（{'{zh}'}）</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">一级标题显示 （一）</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>第{'{zh}'}章</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">一级标题显示 第一章</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail2}'}.</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">二级标题显示 1.</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail2}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">三级标题显示 1.1，四级标题显示 1.1.1</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail3}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">三级标题显示 1，四级标题显示 1.1</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{tail6}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">六级标题只显示当前六级数字</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{num}'}、</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级显示 1、</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>（{'{num}'}）</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级显示 （1）</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{circled}'}</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级显示 ①</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{ALPHA}'}.</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级显示 A.</small></span>
                <span className={NOTE_ITEM}><code className={NOTE_CODE}>{'{roman}'}.</code><small className="min-w-0 text-xs leading-[1.65] text-ink-secondary">当前级显示 i.</small></span>
              </div>
            </div>
          </div>
        </details>
        <div className="col-span-full grid gap-2">
          {config.headings.map((heading, index) => {
            const isExpanded = expandedHeadings.has(index);
            const numExample = headingNumberExample(index, heading);
            return (
              <div
                key={index}
                className={cn(
                  'overflow-hidden rounded-lg border bg-brand-subtle',
                  isExpanded ? HEADING_CARD_STATE.expanded : HEADING_CARD_STATE.collapsed,
                )}
              >
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-4 py-3.5 text-left"
                  aria-expanded={isExpanded}
                  onClick={() => toggleHeading(index)}
                >
                  <span className="text-[15px] font-semibold text-ink">{HEADING_LEVEL_LABELS[index]}</span>
                  <span className="flex-1 text-[13px] text-ink-muted">{numExample || '无编号'}</span>
                  <span className={cn(
                    'text-sm text-ink-muted transition-transform',
                    isExpanded ? HEADING_CHEVRON_STATE.open : HEADING_CHEVRON_STATE.closed,
                  )}>▸</span>
                </button>
                {isExpanded && (
                  <div className="px-4 pb-4">
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
                      <SelectField
                        label="编号格式"
                        value={heading.numbering_format}
                        onChange={(event) => updateHeading(index, { numbering_format: event.target.value as HeadingNumberingFormat })}
                      >
                        {HEADING_NUMBERING_FORMAT_OPTIONS.map((numberingFormat) => <option key={numberingFormat.value} value={numberingFormat.value}>{numberingFormat.label}</option>)}
                      </SelectField>
                      {heading.numbering_format === 'custom' && (
                        <InputField
                          label="自定义格式"
                          value={heading.numbering_template}
                          placeholder="例如：第{zh}章、{tail2}、（{num}）"
                          onChange={(event) => updateHeading(index, { numbering_template: event.target.value })}
                        />
                      )}
                      <FontPickerField
                        label="字体"
                        value={heading.font}
                        options={fontOptions}
                        onChange={(font) => updateHeading(index, { font })}
                      />
                      <SelectField
                        label="字号"
                        value={heading.size}
                        onChange={(event) => updateHeading(index, { size: event.target.value })}
                      >
                        {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
                      </SelectField>
                      <SelectField
                        label="对齐"
                        value={heading.alignment}
                        onChange={(event) => updateHeading(index, { alignment: event.target.value })}
                      >
                        {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
                      </SelectField>
                      <InlineSwitchField
                        label="加粗"
                        checked={heading.bold}
                        onChange={(checked) => updateHeading(index, { bold: checked })}
                      />
                      <InputField
                        type="color"
                        label="文字颜色"
                        controlClassName={COLOR_INPUT_CLASS}
                        value={heading.text_color}
                        onChange={(event) => updateHeading(index, { text_color: event.target.value })}
                      />
                      <InputField
                        label="段前（磅）"
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={heading.spacing_before_pt}
                        onChange={(event) => updateHeading(index, { spacing_before_pt: Number(event.target.value) })}
                      />
                      <InputField
                        label="段后（磅）"
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={heading.spacing_after_pt}
                        onChange={(event) => updateHeading(index, { spacing_after_pt: Number(event.target.value) })}
                      />
                      <InputField
                        label="行距（倍）"
                        type="number"
                        min={0.5}
                        max={5}
                        step={0.1}
                        value={heading.line_spacing}
                        onChange={(event) => updateHeading(index, { line_spacing: Number(event.target.value) })}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );

  const renderBodySettings = () => (
    <>
      <SectionHeading title="正文样式" />
      <div className={SETTINGS_GRID}>
        <FontPickerField
          label="字体"
          hint="支持输入搜索系统字体，常用字体已置顶。"
          className="col-span-full"
          value={config.body_text.font}
          options={fontOptions}
          onChange={(font) => updateBodyText({ font })}
        />
        <SelectField
          label="字号"
          value={config.body_text.size}
          onChange={(event) => updateBodyText({ size: event.target.value })}
        >
          {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
        </SelectField>
        <SelectField
          label="对齐"
          value={config.body_text.alignment}
          onChange={(event) => updateBodyText({ alignment: event.target.value })}
        >
          {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
        </SelectField>
        <InputField
          label="段前（磅）"
          type="number"
          min={0}
          max={100}
          step={1}
          value={config.body_text.spacing_before_pt}
          onChange={(event) => updateBodyText({ spacing_before_pt: Number(event.target.value) })}
        />
        <InputField
          label="段后（磅）"
          type="number"
          min={0}
          max={100}
          step={1}
          value={config.body_text.spacing_after_pt}
          onChange={(event) => updateBodyText({ spacing_after_pt: Number(event.target.value) })}
        />
        <InputField
          label="首行缩进（字符）"
          type="number"
          min={0}
          max={10}
          step={0.5}
          value={config.body_text.first_line_indent_chars}
          onChange={(event) => updateBodyText({ first_line_indent_chars: Number(event.target.value) })}
        />
        <InputField
          label="行间距（倍）"
          type="number"
          min={0.5}
          max={5}
          step={0.1}
          value={config.body_text.line_spacing_multiple}
          onChange={(event) => updateBodyText({ line_spacing_multiple: Number(event.target.value) })}
        />
        <Field
          label="无序列表符号"
          hint="Markdown “- 内容”的无序列表"
          className="col-span-full"
        >
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="无序列表符号">
            {LIST_STYLE_OPTIONS.map((style) => {
              const selected = config.body_text.list_style === style.value;
              return (
                <button
                  type="button"
                  className={cn(
                    'grid h-11 w-11 place-items-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    selected ? BULLET_OPTION_STATE.active : BULLET_OPTION_STATE.idle,
                  )}
                  key={style.value}
                  role="radio"
                  aria-checked={selected}
                  title={style.label}
                  onClick={() => updateBodyText({ list_style: style.value as ListStyle })}
                >
                  <span className="text-[22px] leading-none" style={{ fontFamily: style.font_family }}>{style.icon}</span>
                </button>
              );
            })}
          </div>
        </Field>
        <SelectField
          label="有序列表序号"
          hint="Markdown “1. 内容”的有序列表"
          value={config.body_text.ordered_list_style}
          onChange={(event) => updateBodyText({ ordered_list_style: event.target.value as OrderedListStyle })}
        >
          {ORDERED_LIST_STYLE_OPTIONS.map((style) => <option key={style.value} value={style.value}>{style.label}</option>)}
        </SelectField>
        <InputField
          label="列表缩进（字符）"
          type="number"
          min={0}
          max={10}
          step={0.5}
          value={config.body_text.list_indent_chars}
          onChange={(event) => updateBodyText({ list_indent_chars: Number(event.target.value) })}
        />
      </div>
    </>
  );

  const renderTableCellSettings = (title: string, cellKey: TableCellStyleKey) => {
    const cell = config.table[cellKey];
    return (
      <section className="col-span-full grid gap-3 border-t border-line pt-4">
        <strong className="text-sm font-semibold text-ink">{title}</strong>
        <div className="grid gap-3 min-[480px]:grid-cols-2">
          <FontPickerField
            label="字体"
            value={cell.font}
            options={fontOptions}
            onChange={(font) => updateTableCell(cellKey, { font })}
          />
          <SelectField
            label="字号"
            value={cell.size}
            onChange={(event) => updateTableCell(cellKey, { size: event.target.value })}
          >
            {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
          </SelectField>
          <SelectField
            label="对齐方式"
            value={cell.alignment}
            onChange={(event) => updateTableCell(cellKey, { alignment: event.target.value })}
          >
            {TABLE_CELL_ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
          </SelectField>
          <InputField
            type="color"
            label="文字颜色"
            controlClassName={COLOR_INPUT_CLASS}
            value={cell.text_color}
            onChange={(event) => updateTableCell(cellKey, { text_color: event.target.value })}
          />
          <InputField
            type="color"
            label="背景色"
            controlClassName={COLOR_INPUT_CLASS}
            value={cell.background_color}
            onChange={(event) => updateTableCell(cellKey, { background_color: event.target.value })}
          />
        </div>
      </section>
    );
  };

  const renderTableSettings = () => (
    <>
      <SectionHeading title="表格样式" />
      <div className={SETTINGS_GRID}>
        <InputField
          label="线框宽度"
          type="number"
          min={0}
          max={10}
          step={0.5}
          value={config.table.border_width}
          onChange={(event) => updateTable({ border_width: Number(event.target.value) })}
        />
        <InputField
          type="color"
          label="线框颜色"
          controlClassName={COLOR_INPUT_CLASS}
          value={config.table.border_color}
          onChange={(event) => updateTable({ border_color: event.target.value })}
        />
        <InputField
          label="单元格内边距"
          type="number"
          min={0}
          max={50}
          step={1}
          value={config.table.cell_padding_pt}
          onChange={(event) => updateTable({ cell_padding_pt: Number(event.target.value) })}
        />
        <SwitchField
          label="表格铺满页面"
          checked={config.table.full_width}
          onChange={(checked) => updateTable({ full_width: checked })}
        />
        {renderTableCellSettings('首行', 'header_row')}
        {renderTableCellSettings('首列', 'first_column')}
        {renderTableCellSettings('其余单元格', 'body_cell')}
      </div>
    </>
  );

  const renderImageSettings = () => (
    <>
      <SectionHeading title="图片设置" />
      <div className={SETTINGS_GRID}>
        <InputField
          label="图片最大宽度（%）"
          type="number"
          min={10}
          max={100}
          step={1}
          value={config.image.max_width_percent}
          onChange={(event) => updateImage({ max_width_percent: Number(event.target.value) })}
        />
        <SelectField
          label="图片对齐方式"
          value={config.image.alignment}
          onChange={(event) => updateImage({ alignment: event.target.value })}
        >
          {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
        </SelectField>
        <FontPickerField
          label="图题字体"
          value={config.image.caption_font}
          options={fontOptions}
          onChange={(font) => updateImage({ caption_font: font })}
        />
        <SelectField
          label="图题字号"
          value={config.image.caption_size}
          onChange={(event) => updateImage({ caption_size: event.target.value })}
        >
          {SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
        </SelectField>
        <SelectField
          label="图题对齐方式"
          value={config.image.caption_alignment}
          onChange={(event) => updateImage({ caption_alignment: event.target.value })}
        >
          {ALIGNMENT_OPTIONS.map((alignment) => <option key={alignment} value={alignment}>{alignment}</option>)}
        </SelectField>
        <SwitchField
          label="图题加粗"
          checked={config.image.caption_bold}
          onChange={(checked) => updateImage({ caption_bold: checked })}
        />
        <SwitchField
          label="图题斜体"
          checked={config.image.caption_italic}
          onChange={(checked) => updateImage({ caption_italic: checked })}
        />
      </div>
    </>
  );

  const renderCoverSettings = () => (
    <>
      <SectionHeading title="封皮" />
      <div className={SETTINGS_GRID}>
        <SwitchField
          label="首页不同"
          hint="勾选后首页使用独立页眉页脚，适合封皮不显示页码。"
          className="col-span-full"
          checked={config.page.first_page_different}
          onChange={(checked) => updatePage({ first_page_different: checked })}
        />
      </div>
    </>
  );

  const renderActiveSettings = () => {
    if (activeTab === 'quick') return renderQuickSettings();
    if (activeTab === 'layout') return renderLayoutSettings();
    if (activeTab === 'heading') return renderHeadingSettings();
    if (activeTab === 'body') return renderBodySettings();
    if (activeTab === 'table') return renderTableSettings();
    if (activeTab === 'image') return renderImageSettings();
    if (activeTab === 'cover') return renderCoverSettings();
    return null;
  };

  if (!loaded) {
    return (
      <div className={pageShell}>
        <div className="flex min-h-[320px] items-center justify-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          加载中...
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={pageShell}>
        <Card className="flex min-h-[320px] items-center justify-center p-8">
          <EmptyState
            title="模板加载失败"
            description={loadError}
            action={onBack ? <Button variant="secondary" onClick={onBack}>返回我的模板</Button> : undefined}
          />
        </Card>
      </div>
    );
  }

  const exportDialogTitle = exportProgress.running ? '正在导出测试' : exportProgress.error ? '导出失败' : '导出完成';
  const exportDialogDescription = exportProgress.mermaidCount > 0
    ? `本次包含 ${exportProgress.mermaidCount} 张 Mermaid 图，导出时会通过 mermaid.ink 转换成 Word 图片，速度受网络影响。`
    : '正在使用当前模板导出已生成的技术方案。';

  return (
    <div className={pageShell}>
      <PageHeader
        title={mode === 'create' ? '新建导出模板' : '编辑导出模板'}
        subtitle="配置标书排版样式并实时预览；纸张预览区始终保持白纸黑字。"
      />
      <div className="grid w-full grid-cols-[minmax(0,6fr)_minmax(320px,4fr)] items-start gap-[18px] max-[1100px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-3">
          <Tabs
            items={templateTabs.map((tab) => ({ id: tab.id, label: tab.label }))}
            value={activeTab}
            onChange={(value) => setActiveTab(value)}
            variant="segmented"
            className="flex-wrap"
            ariaLabel="模版设置分类"
          />
          <Card className="min-w-0 overflow-hidden">
            {renderActiveSettings()}
          </Card>
        </div>
        <TemplatePreview config={config} previewStyle={previewStyle} />
      </div>
      <DialogContent
        open={exportProgress.open}
        onOpenChange={(open) => {
          if (!open && !exportProgress.running) {
            setExportProgress(initialExportProgress);
          }
        }}
        size="sm"
        className="max-w-[560px]"
        title={exportDialogTitle}
        description={exportDialogDescription}
        footer={!exportProgress.running ? (
          <>
            {!exportProgress.error && exportProgress.filePath ? (
              <Button variant="primary" onClick={() => { void handleOpenExportedFile(); }}>打开文件</Button>
            ) : null}
            <DialogClose asChild>
              <Button variant={exportProgress.filePath && !exportProgress.error ? 'secondary' : 'primary'}>知道了</Button>
            </DialogClose>
          </>
        ) : undefined}
      >
        <div className="grid gap-3.5">
          <div>
            <Badge tone="brand">导出测试</Badge>
          </div>
          <div
            className="relative h-2.5 overflow-hidden rounded-full bg-surface-subtle"
            role="progressbar"
            aria-label={`导出测试进度 ${exportProgress.progress}%`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(exportProgress.progress)}
          >
            <span className="block h-full rounded-full bg-brand transition-[width] duration-200" style={{ width: `${exportProgress.progress}%` }} />
          </div>
          <p className="m-0 text-[13px] leading-[1.7] text-ink-secondary">
            {exportProgress.message || '正在处理导出任务，请稍候。'}
          </p>
          {exportProgress.warnings.length > 0 && (
            <AlertBanner tone="warning" title="需要核对">
              <div className="grid gap-1.5 text-xs leading-[1.55]">
                {exportProgress.warnings.slice(0, 4).map((warning) => <small key={warning}>{warning}</small>)}
                {exportProgress.warnings.length > 4 && <small>还有 {exportProgress.warnings.length - 4} 条图片提示，请打开导出的 Word 核对。</small>}
              </div>
            </AlertBanner>
          )}
        </div>
      </DialogContent>
      <Dialog.Root open={previewFullscreenOpen} onOpenChange={setPreviewFullscreenOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[1000] bg-line/80" />
          <Dialog.Content
            className="group/fullscreen fixed inset-0 z-[1001] overflow-hidden bg-surface p-0 outline-none"
            data-fullscreen="true"
          >
            <Dialog.Title className="sr-only">全屏预览</Dialog.Title>
            <Dialog.Description className="sr-only">当前模板的全屏排版预览。</Dialog.Description>
            <Dialog.Close asChild>
              <Button variant="secondary" className="absolute right-5 top-[18px] z-[2] h-[38px] rounded-full px-4">
                退出全屏
              </Button>
            </Dialog.Close>
            <TemplatePreview config={config} previewStyle={previewStyle} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <WorkflowActionBar groups={toolbarGroups} label="模版设置保存工具条" />
    </div>
  );
}

export function TemplatePreview({ config, previewStyle }: { config: ExportFormatConfig; previewStyle: CSSProperties }) {
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<PreviewViewportSize>({ width: 0, height: 0 });
  const [paginationMetrics, setPaginationMetrics] = useState<PreviewPaginationMetrics>({ bodyHeight: 0, blockHeights: {} });
  const paperSize = useMemo(() => getPreviewPaperSize(config), [config.page.orientation, config.page.paper_size]);
  const decorativeChrome = isDecorativeHeaderFooterStyle(config.page.header_footer_style);
  // 装饰样式与导出共用同一套共享 SVG 生成器与几何（client/src/shared/chrome），预览所见即导出所得。
  const chrome = useMemo(() => buildChrome(config.page as unknown as Record<string, unknown>), [config.page]);
  const footerText = config.page.footer_enabled ? config.page.footer_text.trim() : '';
  const showFooterArea = Boolean(footerText) || config.page.page_number_enabled;
  const previewScale = useMemo(() => {
    const ratios = [1];
    if (viewportSize.width > 0 && paperSize.widthPx > 0) {
      ratios.push(viewportSize.width / paperSize.widthPx);
    }

    return Math.max(0.01, Math.min(...ratios));
  }, [paperSize.widthPx, viewportSize.width]);
  const scaleBoxStyle = useMemo<CSSProperties>(() => ({
    width: `${paperSize.widthPx * previewScale}px`,
  }), [paperSize.widthPx, previewScale]);
  const pageShellStyle = useMemo<CSSProperties>(() => ({
    width: `${paperSize.widthPx * previewScale}px`,
    height: `${paperSize.heightPx * previewScale}px`,
  }), [paperSize.heightPx, paperSize.widthPx, previewScale]);
  const paperStyle = useMemo<CSSProperties>(() => ({
    ...previewStyle,
    transform: `scale(${previewScale})`,
  }), [previewScale, previewStyle]);

  const renderPageHeader = () => (
    !decorativeChrome && config.page.header_enabled && config.page.header_text.trim() ? (
      <div className={PAPER_PAGE_HEADER_CLASS}>
        {config.page.header_text.trim()}
      </div>
    ) : null
  );

  const renderPageFooter = (pageIndex: number) => {
    if (decorativeChrome || !showFooterArea) return null;
    const pageNo = Math.max(1, Number(config.page.page_number_start) || 1) + pageIndex;
    const pageNumberText = String(config.page.page_number_format || '第{page}页').replace('{page}', String(pageNo));

    return (
      <div className={PAPER_PAGE_FOOTER_CLASS} style={config.page.footer_enabled ? undefined : { textAlign: 'center' }}>
        {footerText && <span>{footerText}</span>}
        {config.page.page_number_enabled && <span>{pageNumberText}</span>}
      </div>
    );
  };

  // 装饰样式的页眉页脚层：装饰 SVG 铺底（按纸张真实比例定位），文字/页码按共享几何的文本框定位。
  const renderChromeLayer = (pageIndex: number) => {
    if (!decorativeChrome) return null;
    const { layout, textLayout } = chrome;
    const xPct = (cm: number) => `${(cm / layout.widthCm) * 100}%`;
    const yPct = (cm: number) => `${(cm / layout.heightCm) * 100}%`;
    const svgBg = (svg: string | null) => (svg ? `url("data:image/svg+xml,${encodeURIComponent(svg)}")` : undefined);
    const boxStyle = (box: ChromeTextBox, align: string, fontVar: string, color: string, bold?: boolean): CSSProperties => ({
      position: 'absolute',
      left: xPct(box.startCm),
      top: yPct(box.topCm),
      width: xPct(Math.max(0, box.endCm - box.startCm)),
      height: yPct(Math.max(0, box.heightCm)),
      display: 'flex',
      alignItems: 'center',
      justifyContent: align === '左对齐' ? 'flex-start' : align === '右对齐' ? 'flex-end' : align === '两端对齐' ? 'space-between' : 'center',
      color,
      fontWeight: bold ? 700 : 400,
      fontFamily: `var(${fontVar}-font, 'SimSun', serif)`,
      fontSize: `var(${fontVar}-size, 9pt)`,
      lineHeight: 1.2,
      whiteSpace: 'nowrap',
      overflow: 'visible',
      pointerEvents: 'none',
    });

    const pageNo = Math.max(1, Number(textLayout.footer.pageNumber.start) || 1) + pageIndex;
    const pad = Math.max(0, Math.min(6, Number(textLayout.footer.pageNumber.pad) || 0));
    const pageNumberText = String(textLayout.footer.pageNumber.format || '第{page}页').replace('{page}', pad > 0 ? String(pageNo).padStart(pad, '0') : String(pageNo));

    return (
      <div className={PAPER_CHROME_LAYER_CLASS} aria-hidden="true">
        {chrome.headerSvg ? (
          <div
            className={PAPER_CHROME_BAND_CLASS}
            style={{ top: 0, height: yPct(layout.headerHeightCm), backgroundImage: svgBg(chrome.headerSvg) }}
          />
        ) : null}
        {textLayout.header.badge && textLayout.header.badgeText ? (
          <div style={boxStyle(textLayout.header.badge.box, textLayout.header.badge.align, '--ef-header', textLayout.header.badge.color, textLayout.header.badge.bold)}>
            {textLayout.header.badgeText}
          </div>
        ) : null}
        {textLayout.header.box && textLayout.header.text ? (
          <div style={boxStyle(textLayout.header.box, textLayout.header.align, '--ef-header', textLayout.header.color, textLayout.header.bold)}>
            {textLayout.header.text}
          </div>
        ) : null}
        {chrome.footerSvg ? (
          <div
            className={PAPER_CHROME_BAND_CLASS}
            style={{ top: yPct(layout.footerTopCm), height: yPct(layout.footerHeightCm), backgroundImage: svgBg(chrome.footerSvg) }}
          />
        ) : null}
        {textLayout.footer.box && textLayout.footer.text ? (
          <div style={boxStyle(textLayout.footer.box, textLayout.footer.align, '--ef-footer', textLayout.footer.color)}>
            {textLayout.footer.text}
          </div>
        ) : null}
        {textLayout.footer.pageNumber.box && textLayout.footer.pageNumber.enabled ? (
          <div style={{
            ...boxStyle(textLayout.footer.pageNumber.box, textLayout.footer.pageNumber.align, '--ef-footer', textLayout.footer.pageNumber.color, textLayout.footer.pageNumber.bold),
            background: textLayout.footer.pageNumber.shadingFill || undefined,
          }}>
            {pageNumberText}
          </div>
        ) : null}
      </div>
    );
  };

  useEffect(() => {
    const node = previewStageRef.current;
    if (!node) return;

    const updateSize = (rect: DOMRectReadOnly) => {
      const nextSize = {
        width: Math.max(0, Math.floor(rect.width)),
        height: Math.max(0, Math.floor(rect.height)),
      };
      setViewportSize((prev) => (
        prev.width === nextSize.width && prev.height === nextSize.height ? prev : nextSize
      ));
    };

    updateSize(node.getBoundingClientRect());
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) updateSize(entry.contentRect);
    });
    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  const renderPreviewHeadingRow = (level: 1 | 2 | 3 | 4 | 5 | 6, id: string, title: string) => {
    const HeadingTag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return (
      <div className={cn(CHAPTER_HEADING_ROW_CLASS, PREVIEW_HEADING_LEVEL[level])}>
        <HeadingTag className={previewHeadingClass(level)}>{headingPreviewTitle(config, level, id, title)}</HeadingTag>
      </div>
    );
  };

  const renderPreviewContentRow = (content: ReactNode) => (
    <div className={CHAPTER_CONTENT_ROW_CLASS}>{content}</div>
  );

  const renderPreviewLeafRow = (level: 1 | 2 | 3 | 4 | 5 | 6, id: string, title: string, content: ReactNode) => {
    if (!config.heading_border.min_heading_left_enabled) {
      return (
        <>
          {renderPreviewHeadingRow(level, id, title)}
          {renderPreviewContentRow(content)}
        </>
      );
    }

    const HeadingTag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return (
      <div className={CHAPTER_LEAF_ROW_CLASS}>
        <div className={cn(CHAPTER_LEAF_TITLE_CLASS, PREVIEW_LEAF_TITLE_LEVEL[level])}>
          <HeadingTag className={previewLeafHeadingClass(level)}>{title}</HeadingTag>
        </div>
        <div className={CHAPTER_LEAF_CONTENT_CLASS}>{content}</div>
      </div>
    );
  };

  const previewBlocks = useMemo<PreviewBlock[]>(() => {
    const serviceTable = (
      <table>
        <thead>
          <tr>
            <th>阶段</th>
            <th>内容</th>
            <th>输出</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>准备</td>
            <td>资料梳理与计划确认</td>
            <td>实施计划</td>
          </tr>
          <tr>
            <td>执行</td>
            <td>方案落地与质量检查</td>
            <td>交付成果</td>
          </tr>
        </tbody>
      </table>
    );
    const processFigure = (
      <figure className={IMAGE_FIGURE_CLASS}>
        <div className={IMAGE_PLACEHOLDER_CLASS}>图片预览</div>
        <figcaption>图 1 项目实施流程示意</figcaption>
      </figure>
    );

    if (config.heading_border.enabled) {
      const frameBlock = (id: string, content: ReactNode, fallbackHeight: number, startsNewPage = false): PreviewBlock => ({
        id,
        fallbackHeight,
        startsNewPage,
        content: (
          <section className={CHAPTER_FRAME_CLASS}>
            {content}
          </section>
        ),
      });

      return [
        frameBlock('frame-1-h1', renderPreviewHeadingRow(1, '1', '项目实施方案'), 58),
        frameBlock('frame-1-intro', renderPreviewContentRow(<p>本节展示模板设置在导出文档中的基础排版效果，包括页面边距、正文样式、标题层级和表格展示。</p>), 74),
        frameBlock('frame-1-h2', renderPreviewHeadingRow(2, '1.1', '总体目标'), 46),
        frameBlock('frame-1-goal', renderPreviewContentRow(<p>围绕项目建设目标，结合招标文件要求，形成可执行、可检查、可交付的技术实施方案。</p>), 74),
        frameBlock('frame-1-h3', renderPreviewHeadingRow(3, '1.1.1', '实施安排'), 42),
        frameBlock('frame-1-plan', renderPreviewContentRow(<p>项目团队将按阶段推进需求确认、方案设计、系统实施、联调测试和验收交付等工作。</p>), 74),
        frameBlock('frame-1-h4', renderPreviewHeadingRow(4, '1.1.1.1', '需求确认'), 38),
        frameBlock('frame-1-confirm', renderPreviewContentRow(<p>明确业务边界、交付范围和关键验收指标，形成统一的实施依据。</p>), 74),
        frameBlock('frame-1-h5', renderPreviewHeadingRow(5, '1.1.1.1.1', '资料收集'), 34),
        frameBlock('frame-1-collect', renderPreviewContentRow(<p>整理招标文件、现状资料和接口清单，支撑后续方案细化。</p>), 74),
        frameBlock('frame-1-leaf-1', renderPreviewLeafRow(6, '1.1.1.1.1.1', '记录归档', <>
                <p>对确认过程、会议纪要和问题闭环结果进行留痕归档。</p>
                <ul>
                  <li>建立项目启动、过程检查和验收交付的闭环机制。</li>
                  <li>按周同步风险、进度和资源需求，确保实施节奏可控。</li>
                </ul>
                <ol>
                  <li>完成资料接收和范围确认。</li>
                  <li>完成过程复核和成果归档。</li>
                </ol>
                {processFigure}
              </>), 250),
        frameBlock('frame-1-leaf-2', renderPreviewLeafRow(6, '1.1.1.1.1.2', '过程复核', <p>对关键节点的确认材料、实施记录和交付清单进行复核，确保过程资料完整一致。</p>), 82),
        frameBlock('frame-1-leaf-3', renderPreviewLeafRow(6, '1.1.1.1.1.3', '资料归档', <p>按项目阶段整理归档目录、会议纪要、问题闭环记录和验收支撑材料。</p>), 82),
        frameBlock('frame-2-h1', renderPreviewHeadingRow(1, '2', '运维保障方案'), 58, config.heading_level1_page_break_before),
        frameBlock('frame-2-intro', renderPreviewContentRow(<p>本章展示第二个一级目录，用于预览一级标题另起页、页眉页脚延续和章节页框跨页排版效果。</p>), 74),
        frameBlock('frame-2-leaf-1', renderPreviewLeafRow(2, '2.1', '监控中心值守', <p>值守团队按照 7×24 小时轮班机制开展监控、告警确认、事件记录和问题派单。</p>), 82),
        frameBlock('frame-2-leaf-2', renderPreviewLeafRow(2, '2.2', '故障响应机制', <><p>发现系统异常后，按照分级响应流程定位影响范围，组织软件、网络和硬件人员协同处理。</p>{serviceTable}</>), 210),
        frameBlock('frame-2-leaf-3', renderPreviewLeafRow(2, '2.3', '巡检维护计划', <p>定期检查系统运行状态、设备资源和关键链路，形成巡检记录和问题整改清单。</p>), 82),
        frameBlock('frame-2-leaf-4', renderPreviewLeafRow(2, '2.4', '质量保障措施', <p>通过交付检查、过程复盘和服务评价，持续优化运维质量和响应效率。</p>), 82),
      ];
    }

    return [
      { id: 'h1-1', fallbackHeight: 64, content: <h1 className={previewHeadingClass(1)}>{headingPreviewTitle(config, 1, '1', '项目实施方案')}</h1> },
      { id: 'p-1', fallbackHeight: 64, content: <p>本节展示模板设置在导出文档中的基础排版效果，包括页面边距、正文样式、标题层级和表格展示。</p> },
      { id: 'h2-1', fallbackHeight: 46, content: <h2 className={previewHeadingClass(2)}>{headingPreviewTitle(config, 2, '1.1', '总体目标')}</h2> },
      { id: 'p-2', fallbackHeight: 64, content: <p>围绕项目建设目标，结合招标文件要求，形成可执行、可检查、可交付的技术实施方案。</p> },
      { id: 'h3-1', fallbackHeight: 40, content: <h3 className={previewHeadingClass(3)}>{headingPreviewTitle(config, 3, '1.1.1', '实施安排')}</h3> },
      { id: 'p-3', fallbackHeight: 64, content: <p>项目团队将按阶段推进需求确认、方案设计、系统实施、联调测试和验收交付等工作。</p> },
      { id: 'h4-1', fallbackHeight: 36, content: <h4 className={previewHeadingClass(4)}>{headingPreviewTitle(config, 4, '1.1.1.1', '需求确认')}</h4> },
      { id: 'p-4', fallbackHeight: 64, content: <p>明确业务边界、交付范围和关键验收指标，形成统一的实施依据。</p> },
      { id: 'h5-1', fallbackHeight: 32, content: <h5 className={previewHeadingClass(5)}>{headingPreviewTitle(config, 5, '1.1.1.1.1', '资料收集')}</h5> },
      { id: 'p-5', fallbackHeight: 64, content: <p>整理招标文件、现状资料和接口清单，支撑后续方案细化。</p> },
      { id: 'h6-1', fallbackHeight: 30, content: <h6 className={previewHeadingClass(6)}>{headingPreviewTitle(config, 6, '1.1.1.1.1.1', '记录归档')}</h6> },
      { id: 'h6-2', fallbackHeight: 30, content: <h6 className={previewHeadingClass(6)}>{headingPreviewTitle(config, 6, '1.1.1.1.1.2', '过程复核')}</h6> },
      { id: 'p-5-2', fallbackHeight: 54, content: <p>对关键节点的确认材料、实施记录和交付清单进行复核，确保过程资料完整一致。</p> },
      { id: 'h6-3', fallbackHeight: 30, content: <h6 className={previewHeadingClass(6)}>{headingPreviewTitle(config, 6, '1.1.1.1.1.3', '资料归档')}</h6> },
      { id: 'p-5-3', fallbackHeight: 54, content: <p>按项目阶段整理归档目录、会议纪要、问题闭环记录和验收支撑材料。</p> },
      { id: 'list-1', fallbackHeight: 110, content: <ul><li>建立项目启动、过程检查和验收交付的闭环机制。</li><li>按周同步风险、进度和资源需求，确保实施节奏可控。</li><li>保留关键过程记录，便于后续审查和复盘。</li></ul> },
      { id: 'ordered-list-1', fallbackHeight: 82, content: <ol><li>完成资料接收和范围确认。</li><li>完成过程复核和成果归档。</li><li>完成验收支撑材料提交。</li></ol> },
      { id: 'figure-1', fallbackHeight: 150, content: processFigure },
      { id: 'table-1', fallbackHeight: 130, content: serviceTable },
      { id: 'h1-2', startsNewPage: config.heading_level1_page_break_before, fallbackHeight: 64, content: <h1 className={previewHeadingClass(1)}>{headingPreviewTitle(config, 1, '2', '运维保障方案')}</h1> },
      { id: 'p-6', fallbackHeight: 82, content: <p>本章展示第二个一级目录，用于预览一级标题另起页、页眉页脚延续和多页排版效果。</p> },
      { id: 'h2-2', fallbackHeight: 46, content: <h2 className={previewHeadingClass(2)}>{headingPreviewTitle(config, 2, '2.1', '监控中心值守')}</h2> },
      { id: 'p-7', fallbackHeight: 90, content: <p>值守团队按照 7×24 小时轮班机制开展监控、告警确认、事件记录和问题派单，确保关键系统异常能够及时发现、及时响应、及时闭环。</p> },
      { id: 'h2-3', fallbackHeight: 46, content: <h2 className={previewHeadingClass(2)}>{headingPreviewTitle(config, 2, '2.2', '故障响应机制')}</h2> },
      { id: 'p-8', fallbackHeight: 90, content: <p>发现系统异常后，按照分级响应流程定位影响范围，组织软件、网络和硬件人员协同处理，并保留处理过程记录。</p> },
      { id: 'h2-4', fallbackHeight: 46, content: <h2 className={previewHeadingClass(2)}>{headingPreviewTitle(config, 2, '2.3', '巡检维护计划')}</h2> },
      { id: 'p-9', fallbackHeight: 72, content: <p>定期检查系统运行状态、设备资源和关键链路，形成巡检记录和问题整改清单。</p> },
      { id: 'h2-5', fallbackHeight: 46, content: <h2 className={previewHeadingClass(2)}>{headingPreviewTitle(config, 2, '2.4', '质量保障措施')}</h2> },
      { id: 'p-10', fallbackHeight: 72, content: <p>通过交付检查、过程复盘和服务评价，持续优化运维质量和响应效率。</p> },
      { id: 'table-2', fallbackHeight: 130, content: serviceTable },
    ];
  }, [config]);

  useEffect(() => {
    const node = measureRef.current;
    if (!node) return;

    let frameId = 0;
    const measure = () => {
      const body = node.querySelector<HTMLElement>('[data-preview-measure-body="true"]');
      if (!body) return;

      const blockHeights: Record<string, number> = {};
      node.querySelectorAll<HTMLElement>('[data-preview-block-id]').forEach((block) => {
        const blockId = block.dataset.previewBlockId;
        if (blockId) blockHeights[blockId] = Math.ceil(block.getBoundingClientRect().height);
      });

      const bodyHeight = Math.floor(body.getBoundingClientRect().height);
      setPaginationMetrics((prev) => (
        prev.bodyHeight === bodyHeight && arePreviewBlockHeightsEqual(prev.blockHeights, blockHeights)
          ? prev
          : { bodyHeight, blockHeights }
      ));
    };
    const scheduleMeasure = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(measure);
    };

    scheduleMeasure();
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(node);
    node.querySelectorAll<HTMLElement>('[data-preview-block-id]').forEach((block) => observer.observe(block));

    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [previewBlocks, previewStyle, showFooterArea]);

  const previewPages = useMemo(() => {
    const bodyHeight = paginationMetrics.bodyHeight || Math.max(240, Math.round(paperSize.heightPx * 0.68));
    const pages: PreviewBlock[][] = [[]];
    let usedHeight = 0;

    previewBlocks.forEach((block) => {
      const measuredHeight = paginationMetrics.blockHeights[block.id] || block.fallbackHeight;
      const blockHeight = Math.max(1, Math.ceil(measuredHeight));
      const currentPage = pages[pages.length - 1];
      const shouldStartNewPage = (block.startsNewPage && currentPage.length > 0)
        || (currentPage.length > 0 && usedHeight + blockHeight > bodyHeight);

      if (shouldStartNewPage) {
        pages.push([]);
        usedHeight = 0;
      }

      pages[pages.length - 1].push(block);
      usedHeight += Math.min(blockHeight, bodyHeight);
    });

    return pages.filter((page) => page.length > 0);
  }, [paginationMetrics.blockHeights, paginationMetrics.bodyHeight, paperSize.heightPx, previewBlocks]);

  const renderPreviewBlock = (block: PreviewBlock, measure = false) => (
    <div key={block.id} className="flow-root preview-block" data-preview-block-id={measure ? block.id : undefined}>
      {block.content}
    </div>
  );

  return (
    <aside
      className="group-data-[fullscreen=true]/fullscreen:relative group-data-[fullscreen=true]/fullscreen:top-auto group-data-[fullscreen=true]/fullscreen:h-screen group-data-[fullscreen=true]/fullscreen:max-h-none group-data-[fullscreen=true]/fullscreen:min-h-0 group-data-[fullscreen=true]/fullscreen:w-full sticky top-0 flex min-w-0 flex-col h-[calc(100vh-160px)] max-h-[calc(100vh-160px)] overflow-hidden bg-transparent max-[1100px]:relative max-[1100px]:top-auto max-[1100px]:h-[520px] max-[1100px]:max-h-none"
      aria-label="模板预览"
    >
      <div
        className="box-border flex min-h-0 w-full flex-1 items-start justify-center overflow-auto bg-transparent pb-[18px] group-data-[fullscreen=true]/fullscreen:h-full group-data-[fullscreen=true]/fullscreen:w-full"
        ref={previewStageRef}
      >
        <div className="relative flex-none" style={scaleBoxStyle}>
          <div className="flex flex-col items-center gap-[18px]">
            {previewPages.map((page, pageIndex) => (
              <div key={pageIndex} className="relative flex-none" style={pageShellStyle}>
                <div className={PAPER_CLASS} style={paperStyle}>
                  {renderChromeLayer(pageIndex)}
                  {renderPageHeader()}
                  <div className={`${PAPER_BODY_CLASS} ${PREVIEW_CONTENT_CLASS}`}>
                    {page.map((block) => renderPreviewBlock(block))}
                  </div>
                  {renderPageFooter(pageIndex)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div
        className="absolute -left-[100000px] top-0 -z-10 w-[var(--ef-page-width,210mm)] invisible pointer-events-none"
        ref={measureRef}
        aria-hidden="true"
      >
        <div className={PAPER_CLASS} style={previewStyle}>
          {renderPageHeader()}
          <div className={`${PAPER_BODY_CLASS} ${PREVIEW_CONTENT_CLASS}`} data-preview-measure-body="true">
            {previewBlocks.map((block) => renderPreviewBlock(block, true))}
          </div>
          {renderPageFooter(0)}
        </div>
      </div>
    </aside>
  );
}

export default ExportFormatPage;
