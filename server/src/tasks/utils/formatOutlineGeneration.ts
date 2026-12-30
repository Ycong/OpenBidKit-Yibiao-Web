// 完整投标文件 / 商务标独立成册的目录生成工作流（Web 版，替代桌面 Agent 驱动的格式章节抽取）。
//
// 桌面 response-file / standalone-business 依赖 Agent 通读招标 Word 原件块结构并核对行号；
// Web 端用一次结构化 LLM 抽取：以招标原文（按当前投标范围裁剪）+ 响应文件要求/商务评分解析结果为输入，
// 输出 { basis, outline: [{ title, description, content_mode, post_award?, children? }] }。
// 结果再经 outlineModes.filterOutlineByMode 按成册模式裁剪并重编号。
import {
  collectJson,
  type OutlineAiService,
  type OutlineItem,
  type OutlinePayload,
} from './outlineGenerationHelpers';
import {
  normalizeOutlineContentModeValue,
  renumberOutlineTree,
  type ModeFilterableItem,
} from '../../technical-plan/outlineModes';

const MAX_TENDER_CHARS = 160000;
const MAX_SECTION_CHARS = 24000;

export const CONTENT_MODE_RULES = `每个叶子节点必须填写 content_mode，只能取以下值之一：
- ai-generate：需要投标人自行编写的技术方案正文、实施方案及无法归入其他专项分类的条目；
- template-fill：常规商务、资格审查与资信证明材料（封面、授权委托书、普通声明承诺、业绩人员表、原文仅给标题要求附证的章节）；
- bid-letter：独立的投标书/投标函/响应函/报价函章节；
- policy-declaration：政府采购中小企业声明函、残疾人福利性单位声明函、监狱企业证明等政策类声明函；
- product-config-list：不含单价合价分解的所投货物/设备技术配置与规格型号清单；
- priced-boq：建设工程类的已标价工程量清单、工程预算书、工程量清单计价表；
- bid-opening-summary：货物/信息化/服务类的开标一览表、报价一览表、唱标表；
- itemized-pricing：开标分项一览表、分项报价表、报价明细表；
- energy-eco-list：节能产品、环境标志产品清单/明细表；
- engineering-appendix：工程施工附表与工程图纸条目（施工设备表、进度计划表、平面布置图等）；
- rule-page：按招标文件评审标准或技术/商务条款逐条列出的页码检索表、点对点应答表、偏离表；
- directory-generate：投标文件自身的目录页（全目录最多一个）；
- manual-fill：无法通过资信库图文或商务表单编制的外部独立非标交付物（如独立 CAD 图纸册、样品提交确认单）。`;

const FORMAT_OUTLINE_INSTRUCTION = `任务：为编写投标文件准备目录。招标文件通常规定投标文件由哪些文件组成并给出格式，目录必须忠实取自这部分内容；找不到格式章节时按“响应文件要求”整理。

步骤：
1. 判断招标文件是否给出投标文件的组成和格式（格式章节可能在正文中，也可能集中在文件末尾的附件组）。找到时 basis 填 "format-template"；找不到时 basis 填 "response-requirements"。
2. basis="format-template"：按格式章节的条目顺序逐个生成节点；不合并、不拆分、不新增、不删除条目；顶层条目作为一级目录，原文有明确上级归组时才生成 children；title 取正式短标题（去掉序号、附件编号前缀，不改写不概括；仅有编号+长说明句时提炼 20 字以内简明标题，说明句放入 description）；只在中标后签订合同/履约阶段使用的条目设置 "post_award": true，其余不填；原文只有标题要求自行编写内容的条目同样作为节点。
3. basis="response-requirements"：依据“响应文件要求”整理投标文件组成，生成一级目录（可含少量 children），覆盖资格证明、商务响应、报价、技术方案等部分。
4. 父节点只包含 children，不填写 content_mode；每个叶子必须填写 content_mode。
${CONTENT_MODE_RULES}
5. 只输出 JSON，格式为 {"basis":"format-template|response-requirements","outline":[{"title":"...","description":"...","content_mode":"...","children":[...]}]}，不要输出解释文字或 Markdown 代码块。`;

export interface FormatOutlineInput {
  outlineMode: 'response-file' | 'standalone-business' | 'standalone-technical';
  tenderMarkdown: string;
  overview: string;
  techRequirements: string;
  responseFileRequirements: string;
  businessScoring: string;
  projectName: string;
}

function truncateText(value: unknown, limit: number): string {
  const text = String(value || '').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n……（内容过长已截断）`;
}

function normalizeNode(raw: unknown, index: number, defaultContentMode: string): ModeFilterableItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const title = String(item.title || '').trim().replace(/^#+\s*/, '');
  if (!title) return null;
  const childrenRaw = Array.isArray(item.children) ? item.children : [];
  const children = childrenRaw
    .map((child, childIndex) => normalizeNode(child, childIndex, defaultContentMode))
    .filter((child): child is ModeFilterableItem => Boolean(child));
  const base: ModeFilterableItem = {
    id: String(index + 1),
    title,
    description: String(item.description || '').trim(),
  };
  if (item.post_award === true || item.postAward === true) base.post_award = true;
  if (children.length) {
    base.children = children;
  } else {
    const rawContentMode = item.content_mode ?? item.contentMode;
    base.contentMode = String(rawContentMode || '').trim()
      ? normalizeOutlineContentModeValue(rawContentMode)
      : defaultContentMode;
  }
  // 保留招标原件块范围（若模型给出了 source），供后续商务模板抽章直接使用。
  const source = item.source && typeof item.source === 'object' ? item.source as Record<string, unknown> : null;
  if (source && Number.isFinite(Number(source.start)) && Number.isFinite(Number(source.end))) {
    base.source = {
      start: Number(source.start),
      end: Number(source.end),
      ...(typeof source.source === 'string' && source.source.trim() ? { source: source.source.trim() } : {}),
    };
  }
  return base;
}

/** 归一化模型返回的格式目录 JSON（供测试直接调用）。 */
export function normalizeFormatOutlineResponse(payload: unknown, defaultContentMode = 'ai-generate'): { basis: string; outline: OutlineItem[] } {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const rawOutline = Array.isArray(root.outline) ? root.outline : [];
  const outline = rawOutline
    .map((item, index) => normalizeNode(item, index, defaultContentMode))
    .filter((item): item is ModeFilterableItem => Boolean(item));
  const numbered = renumberOutlineTree(outline) as unknown as OutlineItem[];
  const basis = root.basis === 'response-requirements' ? 'response-requirements' : 'format-template';
  return { basis, outline: numbered };
}

export async function runFormatOutlineWorkflow(
  aiService: OutlineAiService,
  input: FormatOutlineInput,
  log: (message: string, progress?: number) => Promise<void>,
): Promise<{ outline: OutlinePayload; basis: string }> {
  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: '你是专业的投标文件编制专家，熟悉政府采购、工程招标与投标文件组成结构，只输出符合要求的 JSON。' },
  ];
  if (input.projectName) messages.push({ role: 'user', content: `项目名称：${input.projectName}` });
  if (input.overview) messages.push({ role: 'user', content: `项目概述：\n${truncateText(input.overview, MAX_SECTION_CHARS)}` });
  if (input.responseFileRequirements) {
    messages.push({ role: 'user', content: `响应文件要求（招标解析结果）：\n${truncateText(input.responseFileRequirements, MAX_SECTION_CHARS)}` });
  }
  if (input.businessScoring) {
    messages.push({ role: 'user', content: `商务评分要求（招标解析结果）：\n${truncateText(input.businessScoring, MAX_SECTION_CHARS)}` });
  }
  if (input.techRequirements && input.outlineMode !== 'standalone-business') {
    messages.push({ role: 'user', content: `技术评分要求（招标解析结果）：\n${truncateText(input.techRequirements, MAX_SECTION_CHARS)}` });
  }
  const tender = truncateText(input.tenderMarkdown, MAX_TENDER_CHARS);
  if (tender) messages.push({ role: 'user', content: `招标文件原文：\n${tender}` });
  messages.push({ role: 'user', content: FORMAT_OUTLINE_INSTRUCTION });

  await log('正在按招标文件格式章节/响应文件要求提取投标文件目录。', 30);
  const raw = await collectJson(aiService, {
    messages,
    temperature: 0.2,
    logTitle: '目录生成-投标文件格式目录',
    progressLabel: '正在提取投标文件目录',
  });
  const normalized = normalizeFormatOutlineResponse(raw, input.outlineMode === 'standalone-business' ? 'template-fill' : 'ai-generate');
  if (!normalized.outline.length) {
    throw new Error('模型未返回有效的投标文件目录，请检查招标文件解析结果后重试。');
  }
  await log(`已提取投标文件目录 ${normalized.outline.length} 个一级条目（依据：${normalized.basis === 'format-template' ? '招标文件格式章节' : '响应文件要求'}）。`, 70);
  return { outline: { outline: normalized.outline }, basis: normalized.basis };
}
