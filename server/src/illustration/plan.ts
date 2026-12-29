// 小节配图规划：文本模型阅读小节正文，决定是否配图以及配什么图（生成方式、子引擎/画面形式、画框、图注、内容要求、插入位置）。
// Web 正文为 Markdown，规划结果由 stage 阶段生成图片后以 Markdown 图片 + 图注段落插入。
import { AI_IMAGE_STYLES, AI_IMAGE_STYLE_KEYS, isAiImageStyle, type AiImageStyle } from '../ai/imageGeneration';
import { isFrameSize, type FrameSize } from './render';
import {
  AI_IMAGE_TYPE_TABLE,
  HTML_IMAGE_TYPE_TABLE,
  isSvgMode,
  SVG_IMAGE_TYPE_TABLE,
  type SvgMode,
} from './sources';

export type FigureKind = 'svg' | 'ai' | 'html';
export const FIGURE_KINDS: readonly FigureKind[] = ['svg', 'ai', 'html'];

/** AI 关闭时的精细子模式降级（与桌面 contentImageKinds.cjs 一致）。 */
const AI_DEMOTION_SVG_MODE: Record<string, SvgMode> = { 对比示意图: 'infographic' };
/** HTML 关闭时走 infographic 的类型，其余走 diagram。 */
const HTML_DEMOTION_INFOGRAPHIC_TYPES = new Set(['时间轴图']);

export interface PlannedFigure {
  kind: FigureKind;
  /** kind=svg 时必填 */
  svgMode?: SvgMode;
  /** kind=ai 时必填 */
  style?: AiImageStyle;
  /** 对照表中的图片类型名称（如 流程图 / 甘特图 / 效果图） */
  imageType?: string;
  frameSize: FrameSize;
  /** 图注（不含“图：”前缀） */
  caption: string;
  /** 配图内容要求（传给对应引擎的 prompt） */
  prompt: string;
  /** 正文中用于定位插入位置的原文片段 */
  insertAfter: string;
}

export interface IllustrationPlanMessagesInput {
  sectionTitle: string;
  content: string;
  maxFigures: number;
  /** 本次可用的生成方式，默认仅 svg（兼容旧调用） */
  enabledKinds?: FigureKind[];
  /** HTML 引擎允许的图片类型（用户配置，逗号分隔或数组）；为空表示对照表全部 html 类型 */
  htmlImageTypes?: string[];
}

const PLAN_CONTENT_MAX_CHARS = 8000;

export function parseHtmlImageTypes(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join('、') : String(value ?? '');
  return raw
    .split(/[、,，;；\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 按启用的生成方式裁剪/降级配图类型对照表（与桌面 contentImageKinds.buildImageTypeTable 一致）：
 *  - 关闭 AI：AI 类型降级为 svg 子引擎（对比示意图→infographic，其余→anatomy）；
 *  - 关闭 HTML：HTML 类型降级为 svg 子引擎（时间轴图→infographic，其余→diagram）；
 *  - 开启 HTML 且配置了 htmlImageTypes：仅允许列表内的类型使用 html（含对照表 SVG 行中列出的通用图表类型）。
 */
export function buildImageTypeTable(enabledKinds: FigureKind[], htmlImageTypes: string[] = []): string {
  const enabled = new Set(enabledKinds);
  const allowedHtml = new Set(htmlImageTypes.map((item) => item.trim()).filter(Boolean));
  const htmlAllowed = (name: string) => enabled.has('html') && (!allowedHtml.size || allowedHtml.has(name));
  const svgTargetFor = (target: string): string => {
    if (!target.startsWith('svg:')) return 'svg:diagram';
    return target;
  };
  const htmlPreferred = (name: string) => enabled.has('html') && allowedHtml.size > 0 && allowedHtml.has(name);
  const rewriteLine = (line: string): string => {
    const match = line.match(/^(.+)=(ai|html|svg(?::(?:infographic|diagram|anatomy))?)$/);
    if (!match) return line;
    const [, name, target] = match;
    const baseKind = target.startsWith('svg') ? 'svg' : target;
    if (baseKind === 'svg') {
      if (htmlPreferred(name)) return `${name}=html`;
      return enabled.has('svg') ? line : '';
    }
    if (baseKind === 'ai') {
      if (enabled.has('ai')) return line;
      return enabled.has('svg') ? `${name}=svg:${AI_DEMOTION_SVG_MODE[name] || 'anatomy'}` : '';
    }
    if (htmlAllowed(name)) return line;
    return enabled.has('svg') ? `${name}=svg:${HTML_DEMOTION_INFOGRAPHIC_TYPES.has(name) ? 'infographic' : 'diagram'}` : '';
  };
  const sections: string[] = [SVG_IMAGE_TYPE_TABLE, HTML_IMAGE_TYPE_TABLE, AI_IMAGE_TYPE_TABLE];
  const merged: string[] = [];
  for (const section of sections) {
    for (const line of section.split('\n')) {
      const rewritten = rewriteLine(line);
      if (!rewritten) continue;
      if (!merged.includes(rewritten)) merged.push(rewritten);
    }
    merged.push('');
  }
  return merged.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function aiStyleListText(): string {
  return Object.entries(AI_IMAGE_STYLES)
    .map(([key, meta]) => `${key}=${meta.label}（${meta.usage}）`)
    .join('、');
}

function normalizeEnabledKinds(value: unknown): FigureKind[] {
  if (!Array.isArray(value)) return ['svg'];
  const kinds = value.filter((item): item is FigureKind => typeof item === 'string' && (FIGURE_KINDS as readonly string[]).includes(item));
  return kinds.length ? [...new Set(kinds)] : ['svg'];
}

export function buildIllustrationPlanMessages(input: IllustrationPlanMessagesInput): Array<{ role: string; content: string }> {
  const maxFigures = Math.max(0, Math.min(5, Math.round(Number(input.maxFigures) || 0)));
  const content = String(input.content || '').trim();
  const clipped = content.length > PLAN_CONTENT_MAX_CHARS ? `${content.slice(0, PLAN_CONTENT_MAX_CHARS)}\n……（正文过长已截断）` : content;
  const enabledKinds = normalizeEnabledKinds(input.enabledKinds ?? ['svg', 'html', 'ai']);
  const table = buildImageTypeTable(enabledKinds, input.htmlImageTypes || []);
  const kindList = enabledKinds.join(' / ');
  const kindRules: string[] = [];
  if (enabledKinds.includes('svg')) {
    kindRules.push('- kind=svg：必须填写 svg_mode（infographic=AntV 信息图、diagram=出版级蓝图纯 SVG、anatomy=3D 等轴测工程图），按对照表中 svg:infographic / svg:diagram / svg:anatomy 选择；适合流程、层级、闭环、对比、空间布置、物理结构等结构关系图。');
  }
  if (enabledKinds.includes('html')) {
    kindRules.push('- kind=html：必须填写 frame_size，不需要 svg_mode 或 style；适合甘特图、时间轴图、界面原型图、热力图、散点图、瀑布图、箱线图、仪表图等排版类与数据统计图表类配图。');
  }
  if (enabledKinds.includes('ai')) {
    kindRules.push(`- kind=ai：必须填写 style（画面形式），适合实物示意图、场景示意图、效果图、概念图、工艺示意图、操作示意图、对比示意图等写实/示意类画面；style 只能从下列取值中选择：${aiStyleListText()}。prompt 按主体、可见元素、视角景别与构图、环境光线正向描述画面，注明画面形式名称，不写与 style 冲突的风格，不虚构数值、型号、品牌、单位名称或可读文字。`);
  }
  const schemaExample: Record<string, string> = { kind: enabledKinds.join('|') };
  if (enabledKinds.includes('svg')) schemaExample.svg_mode = 'infographic|diagram|anatomy';
  if (enabledKinds.includes('ai')) schemaExample.style = AI_IMAGE_STYLE_KEYS.join('|');
  schemaExample.image_type = '对照表中的图片类型名称';
  schemaExample.frame_size = 'wide|square|tall|panorama';
  schemaExample.caption = '…';
  schemaExample.prompt = '…';
  schemaExample.insert_after = '…';
  const system = `你是投标技术方案的配图编辑，负责为一个小节规划配图。可用生成方式：${kindList}（按对照表选择，只能使用对照表中列出的生成方式）。

规则：
1. 每个小节最多 ${maxFigures} 张图；没有合适的配图位置就返回空数组，不要为凑数而配图。
2. 只为“用图形表达明显优于纯文字”的内容配图：流程、层级、组成架构、闭环、对比、时间轴、空间布置、物理结构、原理剖视、数据统计等；纯叙述、纯数据罗列、空泛口号不配图。
3. 不要把整节内容硬塞进一张图；一张图只表达一个清晰的结构或关系，节点/条目控制在 3～9 个。
4. 图片类型与生成方式必须按下面对照表选择（只允许表中出现的方式）：
${table}
5. 生成方式约束：
${kindRules.join('\n')}
6. 画框比例：wide（3:2，适合流程/层级/时间轴/甘特图）、square（1:1，适合环形/四象限/卡片网格/仪表图）、tall（3:4，适合纵向层级/漏斗）、panorama（16:9，适合横向长流程）；不确定时用 wide。
7. caption 为 8～16 字图注，概括图意，不要以“图”字或编号开头。
8. prompt 写清：图片类型、表达目的、主要对象/分区/节点及其逻辑或空间关系、需要出现的准确中文标签与数据；只使用正文已有的事实，不虚构数据、型号、品牌或承诺；节点文案要精炼（短标题 + 简短副标）。
9. insert_after 必须原样摘自正文某一段落开头的 10～30 个字（用于定位插图位置），不得改写或编造；该段落应紧跟图片要说明的内容。

只返回 JSON 对象：${JSON.stringify({ figures: [schemaExample] })}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `小节标题：${String(input.sectionTitle || '未命名小节').trim()}\n\n小节正文：\n${clipped}` },
  ];
}

export interface NormalizeIllustrationPlanOptions {
  enabledKinds?: FigureKind[];
}

/** 归一化模型返回的配图规划：过滤非法生成方式/子引擎/画面形式/画框、空 prompt，去重并限制数量。 */
export function normalizeIllustrationPlan(value: unknown, maxFigures: number, options: NormalizeIllustrationPlanOptions = {}): { figures: PlannedFigure[] } {
  const limit = Math.max(0, Math.min(5, Math.round(Number(maxFigures) || 0)));
  const enabled = new Set(normalizeEnabledKinds(options.enabledKinds ?? ['svg', 'html', 'ai']));
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const rawList = Array.isArray(value)
    ? value
    : Array.isArray(source.figures)
      ? source.figures
      : Array.isArray(source.items)
        ? source.items
        : [];
  const figures: PlannedFigure[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const rawKind = String(item.kind ?? item.generation ?? '').trim().toLowerCase();
    const svgMode = String(item.svg_mode ?? item.svgMode ?? '').trim().toLowerCase();
    const style = String(item.style ?? '').trim();
    const frameSize = String(item.frame_size ?? item.frameSize ?? 'wide').trim().toLowerCase();
    const prompt = String(item.prompt ?? '').trim();
    const caption = String(item.caption ?? item.title ?? '').trim().replace(/^图\s*[:：]?\s*/, '').replace(/\s+/g, ' ').slice(0, 40);
    const insertAfter = String(item.insert_after ?? item.insertAfter ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const imageType = String(item.image_type ?? item.imageType ?? '').trim().replace(/\s+/g, ' ').slice(0, 24);

    let kind: FigureKind | null = null;
    if (rawKind === 'svg' || rawKind === 'mermaid') kind = 'svg';
    else if (rawKind === 'ai') kind = 'ai';
    else if (rawKind === 'html') kind = 'html';
    else if (!rawKind) {
      if (svgMode) kind = 'svg';
      else if (style) kind = 'ai';
    }
    if (!kind || !enabled.has(kind)) continue;
    if (kind === 'svg' && !isSvgMode(svgMode)) continue;
    if (kind === 'ai' && !isAiImageStyle(style)) continue;
    if (!isFrameSize(frameSize) || !prompt) continue;

    const key = `${kind}|${kind === 'svg' ? svgMode : kind === 'ai' ? style : ''}|${caption}|${prompt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const figure: PlannedFigure = { kind, frameSize, caption, prompt, insertAfter };
    if (kind === 'svg') figure.svgMode = svgMode as SvgMode;
    if (kind === 'ai') figure.style = style as AiImageStyle;
    if (imageType) figure.imageType = imageType;
    figures.push(figure);
    if (figures.length >= limit) break;
  }
  return { figures };
}

export function validateIllustrationPlan(value: unknown): void {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { figures?: unknown }).figures)) {
    throw new Error('配图规划必须是包含 figures 数组的对象');
  }
}

export interface PlanSectionFiguresDeps {
  collectJsonResponse: (request: Record<string, unknown>) => Promise<{ figures: PlannedFigure[] }>;
  sectionTitle: string;
  content: string;
  maxFigures: number;
  sectionId?: string;
  enabledKinds?: FigureKind[];
  htmlImageTypes?: string[];
}

/** 调用文本模型为单个小节规划配图；无配图或解析失败返回空数组。 */
export async function planSectionFigures(deps: PlanSectionFiguresDeps): Promise<PlannedFigure[]> {
  const maxFigures = Math.max(0, Math.min(5, Math.round(Number(deps.maxFigures) || 0)));
  if (maxFigures <= 0) return [];
  if (!String(deps.content || '').trim()) return [];
  const enabledKinds = normalizeEnabledKinds(deps.enabledKinds ?? ['svg', 'html', 'ai']);
  const result = await deps.collectJsonResponse({
    messages: buildIllustrationPlanMessages({
      sectionTitle: deps.sectionTitle,
      content: deps.content,
      maxFigures,
      enabledKinds,
      htmlImageTypes: deps.htmlImageTypes,
    }),
    temperature: 0.2,
    logTitle: `正文配图规划-${deps.sectionId || 'section'}-${deps.sectionTitle || '未命名章节'}`,
    progressLabel: '正文配图规划',
    failureMessage: '模型返回的配图规划格式无效',
    normalizer: (value: unknown) => normalizeIllustrationPlan(value, maxFigures, { enabledKinds }),
    validator: validateIllustrationPlan,
    max_retries: 1,
  });
  // 再归一化一次：不依赖调用方是否已执行 normalizer（幂等，兼容直接注入桩的测试/复用方）。
  return normalizeIllustrationPlan(result, maxFigures, { enabledKinds }).figures;
}

/**
 * 在总配额与分方式配额内挑选最终要生成的配图：按小节轮流取（先各小节第 1 张，再第 2 张），
 * 避免配额被前几个小节吃光；同一方式超过上限时跳过该类候选。
 */
export function selectFiguresWithinBudget<T extends { sectionId: string; figure?: { kind?: FigureKind } }>(
  planned: T[],
  budget: number,
  kindBudgets?: Partial<Record<FigureKind, number>>,
): T[] {
  const limit = Math.max(0, Math.round(Number(budget) || 0));
  if (limit <= 0) return [];
  const budgets = kindBudgets || {};
  const used: Record<string, number> = {};
  const buckets = new Map<string, T[]>();
  for (const item of planned) {
    const list = buckets.get(item.sectionId);
    if (list) list.push(item);
    else buckets.set(item.sectionId, [item]);
  }
  const selected: T[] = [];
  const maxPerSection = Math.max(0, ...[...buckets.values()].map((list) => list.length));
  for (let round = 0; round < maxPerSection && selected.length < limit; round += 1) {
    for (const list of buckets.values()) {
      const item = list[round];
      if (!item) continue;
      const kind = item.figure?.kind;
      if (kind && typeof budgets[kind] === 'number' && (used[kind] || 0) >= Math.max(0, Math.round(budgets[kind] as number))) {
        continue;
      }
      if (kind) used[kind] = (used[kind] || 0) + 1;
      selected.push(item);
      if (selected.length >= limit) break;
    }
  }
  return selected;
}
