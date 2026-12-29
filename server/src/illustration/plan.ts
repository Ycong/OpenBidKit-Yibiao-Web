// 小节配图规划：文本模型阅读小节正文，决定是否配图以及配什么图（子引擎、画框、图注、内容要求、插入位置）。
// Web 正文为 Markdown，规划结果由 stage 阶段生成图片后以 Markdown 图片 + 图注段落插入。
import { isFrameSize, type FrameSize } from './render';
import { isSvgMode, SVG_IMAGE_TYPE_TABLE, type SvgMode } from './sources';

export interface PlannedFigure {
  svgMode: SvgMode;
  frameSize: FrameSize;
  /** 图注（不含“图：”前缀） */
  caption: string;
  /** 配图内容要求（传给 SVG 子引擎的 prompt） */
  prompt: string;
  /** 正文中用于定位插入位置的原文片段 */
  insertAfter: string;
}

export interface IllustrationPlanMessagesInput {
  sectionTitle: string;
  content: string;
  maxFigures: number;
}

const PLAN_CONTENT_MAX_CHARS = 8000;

export function buildIllustrationPlanMessages(input: IllustrationPlanMessagesInput): Array<{ role: string; content: string }> {
  const maxFigures = Math.max(0, Math.min(5, Math.round(Number(input.maxFigures) || 0)));
  const content = String(input.content || '').trim();
  const clipped = content.length > PLAN_CONTENT_MAX_CHARS ? `${content.slice(0, PLAN_CONTENT_MAX_CHARS)}\n……（正文过长已截断）` : content;
  const system = `你是投标技术方案的配图编辑，负责为一个小节规划配图。配图统一由 SVG 子引擎绘制（信息图 / 出版级蓝图 / 3D 等轴测工程图）。

规则：
1. 每个小节最多 ${maxFigures} 张图；没有合适的配图位置就返回空数组，不要为凑数而配图。
2. 只为“用图形表达明显优于纯文字”的内容配图：流程、层级、组成架构、闭环、对比、时间轴、空间布置、物理结构、原理剖视等；纯叙述、纯数据罗列、空泛口号不配图。
3. 不要把整节内容硬塞进一张图；一张图只表达一个清晰的结构或关系，节点/条目控制在 3～9 个。
4. 图片类型与子引擎必须按下面对照表选择（只允许 svg 行）：
${SVG_IMAGE_TYPE_TABLE}
5. 画框比例：wide（3:2，适合流程/层级/时间轴）、square（1:1，适合环形/四象限/卡片网格）、tall（3:4，适合纵向层级/漏斗）、panorama（16:9，适合横向长流程）；不确定时用 wide。
6. caption 为 8～16 字图注，概括图意，不要以“图”字或编号开头。
7. prompt 写清：图片类型、表达目的、主要对象/分区/节点及其逻辑或空间关系、需要出现的准确中文标签与数据；只使用正文已有的事实，不虚构数据、型号、品牌或承诺；节点文案要精炼（短标题 + 简短副标）。
8. insert_after 必须原样摘自正文某一段落开头的 10～30 个字（用于定位插图位置），不得改写或编造；该段落应紧跟图片要说明的内容。

只返回 JSON 对象：{"figures":[{"svg_mode":"infographic|diagram|anatomy","frame_size":"wide|square|tall|panorama","caption":"…","prompt":"…","insert_after":"…"}]}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `小节标题：${String(input.sectionTitle || '未命名小节').trim()}\n\n小节正文：\n${clipped}` },
  ];
}

/** 归一化模型返回的配图规划：过滤非法子引擎/画框、空 prompt，去重并限制数量。 */
export function normalizeIllustrationPlan(value: unknown, maxFigures: number): { figures: PlannedFigure[] } {
  const limit = Math.max(0, Math.min(5, Math.round(Number(maxFigures) || 0)));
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
    const svgMode = String(item.svg_mode ?? item.svgMode ?? '').trim().toLowerCase();
    const frameSize = String(item.frame_size ?? item.frameSize ?? 'wide').trim().toLowerCase();
    const prompt = String(item.prompt ?? '').trim();
    const caption = String(item.caption ?? item.title ?? '').trim().replace(/^图\s*[:：]?\s*/, '').replace(/\s+/g, ' ').slice(0, 40);
    const insertAfter = String(item.insert_after ?? item.insertAfter ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!isSvgMode(svgMode) || !isFrameSize(frameSize) || !prompt) continue;
    const key = `${svgMode}|${caption}|${prompt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    figures.push({ svgMode, frameSize, caption, prompt, insertAfter });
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
}

/** 调用文本模型为单个小节规划配图；无配图或解析失败返回空数组。 */
export async function planSectionFigures(deps: PlanSectionFiguresDeps): Promise<PlannedFigure[]> {
  const maxFigures = Math.max(0, Math.min(5, Math.round(Number(deps.maxFigures) || 0)));
  if (maxFigures <= 0) return [];
  if (!String(deps.content || '').trim()) return [];
  const result = await deps.collectJsonResponse({
    messages: buildIllustrationPlanMessages({ sectionTitle: deps.sectionTitle, content: deps.content, maxFigures }),
    temperature: 0.2,
    logTitle: `正文配图规划-${deps.sectionId || 'section'}-${deps.sectionTitle || '未命名章节'}`,
    progressLabel: '正文配图规划',
    failureMessage: '模型返回的配图规划格式无效',
    normalizer: (value: unknown) => normalizeIllustrationPlan(value, maxFigures),
    validator: validateIllustrationPlan,
    max_retries: 1,
  });
  // 再归一化一次：不依赖调用方是否已执行 normalizer（幂等，兼容直接注入桩的测试/复用方）。
  return normalizeIllustrationPlan(result, maxFigures).figures;
}

/**
 * 在总配额内挑选最终要生成的配图：按小节轮流取（先各小节第 1 张，再第 2 张），
 * 避免配额被前几个小节吃光。
 */
export function selectFiguresWithinBudget<T extends { sectionId: string }>(planned: T[], budget: number): T[] {
  const limit = Math.max(0, Math.round(Number(budget) || 0));
  if (limit <= 0) return [];
  const buckets = new Map<string, T[]>();
  for (const item of planned) {
    const list = buckets.get(item.sectionId);
    if (list) list.push(item);
    else buckets.set(item.sectionId, [item]);
  }
  const selected: T[] = [];
  let round = 0;
  while (selected.length < limit) {
    let added = false;
    for (const list of buckets.values()) {
      const item = list[round];
      if (!item) continue;
      selected.push(item);
      added = true;
      if (selected.length >= limit) break;
    }
    if (!added) break;
    round += 1;
  }
  return selected;
}
