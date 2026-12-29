// 商务表格叶子自动生成（Web 简化版）。
//
// 桌面版通过 Pi Agent + 资信库 + 校验工具 + OpenXmlHelper 生成商务表格（rule-page / priced-boq /
// bid-opening-summary 等）。Web 版先实现商务表格叶子：rule-page（规则和页码 / 点对点应答）、
// bid-opening-summary（开标一览表）、priced-boq（已标价工程量清单）、itemized-pricing（开标分项一览表）、
// energy-eco-list（节能环保清单）、product-config-list（产品配置清单），按招标分析结果与
// 全局事实生成 Markdown 表格正文并保存到章节 content，由整本导出渲染为 Word 表格。
//
// 与桌面差异（后续补齐）：
//  - 不调用桌面 Agent 工具链与 C# 校验，无资信库图片挂载、无页码引用（页码列写【待填写：页码】）；
//  - 不生成商务模板字段槽位，仅输出表格正文。
import { collectOutlineLeaves } from './outlineModes';

/** 本切片支持的商务表格类叶子内容模式。 */
export const BUSINESS_TABLE_CONTENT_MODES = new Set<string>([
  'rule-page',
  'bid-opening-summary',
  'priced-boq',
  'itemized-pricing',
  'energy-eco-list',
  'product-config-list',
]);

export interface BusinessTableLeaf {
  id: string;
  title: string;
  contentMode: string;
  description?: string;
}

export interface BusinessTableContext {
  projectOverview?: string;
  techRequirements?: string;
  bidAnalysisTasks?: Record<string, { label?: string; status?: string; content?: string }>;
  globalFacts?: Array<{ title?: string; content?: string }>;
  outline?: Array<Record<string, unknown>>;
  bidSectionMode?: string;
  selectedSectionTitle?: string;
}

const MAX_ANALYSIS_CHARS = 8000;
const MAX_FACTS_CHARS = 6000;

function truncate(text: string, limit: number): string {
  const value = String(text || '').trim();
  return value.length > limit ? `${value.slice(0, limit)}\n…（已截断）` : value;
}

function itemContentMode(item: Record<string, unknown>): string {
  return String(item.contentMode ?? item.content_mode ?? '');
}

/** 收集当前目录中可自动生成表格的商务叶子。 */
export function collectBusinessTableLeaves(outline: unknown): BusinessTableLeaf[] {
  const items = (Array.isArray(outline) ? outline : []) as Array<Record<string, unknown>>;
  return collectOutlineLeaves(items)
    .map(({ item }) => item)
    .filter((item) => BUSINESS_TABLE_CONTENT_MODES.has(itemContentMode(item)))
    .map((item) => ({
      id: String(item.id || ''),
      title: String(item.title || '').trim() || '未命名章节',
      contentMode: itemContentMode(item),
      ...(String(item.description || '').trim() ? { description: String(item.description).trim() } : {}),
    }));
}

function formatOutlineTitles(items: Array<Record<string, unknown>>, depth = 0, lines: string[] = []): string[] {
  for (const item of items || []) {
    const title = String(item.title || '').trim();
    const mode = itemContentMode(item);
    if (title) lines.push(`${'  '.repeat(depth)}- ${title}${mode ? `（${mode}）` : ''}`);
    const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
    if (children.length) formatOutlineTitles(children, depth + 1, lines);
  }
  return lines;
}

function buildContextText(context: BusinessTableContext): string {
  const parts: string[] = [];
  if (context.projectOverview?.trim()) parts.push(`【项目概述】\n${truncate(context.projectOverview, 4000)}`);
  if (context.techRequirements?.trim()) parts.push(`【技术需求摘要】\n${truncate(context.techRequirements, 4000)}`);

  const analysisLines: string[] = [];
  for (const task of Object.values(context.bidAnalysisTasks || {})) {
    if (task?.status && task.status !== 'success') continue;
    const content = String(task?.content || '').trim();
    if (!content) continue;
    analysisLines.push(`### ${task?.label || '招标分析'}\n${truncate(content, MAX_ANALYSIS_CHARS)}`);
  }
  if (analysisLines.length) parts.push(`【招标分析】\n${analysisLines.join('\n\n')}`);

  const factLines = (context.globalFacts || [])
    .map((group) => {
      const content = String(group?.content || '').trim();
      if (!content) return '';
      return `### ${String(group?.title || '全局事实').trim()}\n${content}`;
    })
    .filter(Boolean);
  if (factLines.length) parts.push(`【全局事实】\n${truncate(factLines.join('\n\n'), MAX_FACTS_CHARS)}`);

  const outlineLines = formatOutlineTitles(context.outline || []);
  if (outlineLines.length) parts.push(`【投标文件目录】\n${truncate(outlineLines.join('\n'), 4000)}`);
  if (context.bidSectionMode) {
    const modeLabel = context.bidSectionMode === 'multiple' ? '多标段' : '单标段';
    parts.push(`【投标范围】\n成册模式：${modeLabel}${context.selectedSectionTitle ? `；当前标段/包：${context.selectedSectionTitle}` : '；未选择具体标段/包'}`);
  }
  return parts.join('\n\n');
}

const TABLE_RULES: Record<string, { label: string; header: string; rules: string }> = {
  'rule-page': {
    label: '规则和页码（评审标准 / 点对点应答 / 偏离表）',
    header: '| 序号 | 评审因素/条款 | 招标要求 | 响应说明 | 页码 |',
    rules: [
      '逐条列出招标文件中的评审标准、评分项或技术/商务条款要求，按原文顺序，不得合并或遗漏；',
      '响应说明以投标人确定性承诺口吻编写，不得照抄“包括但不限于、推荐品牌、须提供”等招标提问口吻；',
      '不得编造资质、证书、业绩、人员、检测报告或报价；缺少依据的内容写【待填写：原因】；',
      '页码列统一写【待填写：页码】，不得手写具体页码数字；',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
      '若招标分析中没有可提取的条款，输出表头加一行“【待填写：请按招标文件逐条补充】”。',
    ].join('\n'),
  },
  'bid-opening-summary': {
    label: '开标一览表',
    header: '| 序号 | 项目名称 | 投标总价（元） | 工期/交货期 | 质保期 | 备注 |',
    rules: [
      '按开标一览表口径汇总投标总价、工期/交货期、质保期等关键信息；',
      '项目名称、项目编号、投标人名称等只能取【全局事实】【招标分析】中的真实信息；',
      '投标总价没有权威数值时写【待填写：投标总价】，工期/质保期无依据时写【待填写：工期/交货期】或【待填写：质保期】，严禁编造金额、日期或承诺；',
      '一般只输出一行汇总数据；如招标要求按分项/标包列示，可按标包或大类逐行列出并保持总价口径一致。',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
    ].join('\n'),
  },
  'priced-boq': {
    label: '已标价工程量清单',
    header: '| 序号 | 项目编码 | 项目名称 | 项目特征描述 | 计量单位 | 工程量 | 综合单价（元） | 合价（元） |',
    rules: [
      '优先按【招标分析】中的采购清单、工程量清单、分项报价或货物需求逐项列示；',
      '工程量、计量单位、项目特征描述须取自招标原文或分析结果，不得臆造；',
      '综合单价与合价没有权威报价数据时统一写【待填写：综合单价】/【待填写：合价】，严禁编造价格；',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
      '若招标分析中没有可提取的清单项，输出表头加一行“【待填写：请按招标文件工程量清单逐项补充】”。',
    ].join('\n'),
  },
  'itemized-pricing': {
    label: '开标分项一览表',
    header: '| 序号 | 分项名称 | 品牌/型号/规格 | 数量 | 单位 | 单价（元） | 合价（元） | 备注 |',
    rules: [
      '按【招标分析】中的货物需求、分项报价表或开标分项一览表要求逐项列示；',
      '品牌、型号、规格、制造商只能取【全局事实】【招标分析】中的真实信息，不得臆造；缺少依据时写【待填写：品牌/型号】等；',
      '数量、单位须取自招标原文；单价、合价没有权威数据时写【待填写：单价】/【待填写：合价】，严禁编造价格；',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
      '如缺少分项清单，输出表头加一行“【待填写：请按招标文件分项报价表逐项补充】”。',
    ].join('\n'),
  },
  'energy-eco-list': {
    label: '节能环保产品清单',
    header: '| 序号 | 产品名称 | 品牌/型号 | 制造商 | 认证类型 | 认证证书编号 | 获证产品金额（元） | 占投标总价比例 | 备注 |',
    rules: [
      '只列示【招标分析】【全局事实】中有明确依据的节能产品、环境标志产品或环保产品，不得把普通产品臆造为获证产品；',
      '认证类型（节能产品/环境标志产品等）、认证证书编号、制造商只能取真实资料；缺少依据时写【待填写：认证证书编号】等；',
      '获证产品金额优先取全局事实中的权威金额；没有权威金额时写【待填写：获证产品金额】，严禁编造；占投标总价比例无法计算时写【待填写：占比】；',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
      '如没有节能环保产品依据，输出表头加一行“【待填写：请按招标文件节能环保清单要求补充】”。',
    ].join('\n'),
  },
  'product-config-list': {
    label: '投标产品配置清单',
    header: '| 序号 | 产品名称 | 品牌 | 规格型号 | 制造商 | 数量 | 单位 | 技术参数/配置说明 | 备注 |',
    rules: [
      '按【招标分析】中的采购清单、技术参数或产品配置要求逐项列示；',
      '品牌、规格型号、制造商、技术参数只能取【全局事实】【招标分析】中的真实信息，不得臆造；缺少依据时写【待填写：规格型号】等；',
      '数量、单位须取自招标原文；不涉及报价，不要填写单价或合价；',
      '涉及标段/包号时，使用【投标范围】中的当前标段/包名称；单标段且招标未划分包号时填“/”，不得留空；',
      '如缺少配置清单，输出表头加一行“【待填写：请按招标文件产品配置清单逐项补充】”。',
    ].join('\n'),
  },
};

/** 构造商务表格生成的对话消息（system + user）。 */
export function buildBusinessTableMessages(input: { leaf: BusinessTableLeaf; context: BusinessTableContext }): Array<{ role: 'system' | 'user'; content: string }> {
  const { leaf, context } = input;
  const spec = TABLE_RULES[leaf.contentMode];
  if (!spec) throw new Error(`不支持的商务表格类型：${leaf.contentMode}`);
  const contextText = buildContextText(context);
  const user = [
    `请编制投标文件章节《${leaf.title}》的表格正文，类型：${spec.label}。`,
    leaf.description ? `章节说明：${leaf.description}` : '',
    '',
    '【项目资料】',
    contextText || '（暂无项目资料）',
    '',
    '【输出要求】',
    `1. 仅输出一张 Markdown 表格，不要输出标题、代码块围栏（\`\`\`）、说明文字或前后缀。`,
    `2. 表头固定为：\n${spec.header}\n   （第二行为 | --- | --- | ... 分隔行）`,
    `3. 编制规则：\n${spec.rules}`,
    '4. 单元格内多项内容用顿号、分号或短句分隔，禁止使用 <br> 或 HTML 标签。',
    '5. 所有缺失数据必须显式写【待填写：…】，不得留空、不得编造。',
  ].filter(Boolean).join('\n');
  return [
    {
      role: 'system',
      content: '你是专业的投标文件商务表格编制专家，严格依据给定项目资料编制表格，不编造任何资质、业绩、人员、报价或承诺；只输出 Markdown 表格。',
    },
    { role: 'user', content: user },
  ];
}

/** 清理模型输出：去掉代码块围栏与首尾空白，并校验确实是 Markdown 表格。 */
export function normalizeBusinessTableMarkdown(raw: unknown): string {
  let text = String(raw ?? '').trim();
  const fenced = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/);
  if (fenced) text = fenced[1].trim();
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const tableLines = lines.filter((line) => line.startsWith('|') && line.endsWith('|'));
  if (tableLines.length < 2) {
    throw new Error('生成的商务表格内容不是有效的 Markdown 表格。');
  }
  return tableLines.join('\n');
}

/** 调用 AI 生成单个商务表格叶子的 Markdown 表格内容。 */
export async function generateBusinessTableContent(
  input: { leaf: BusinessTableLeaf; context: BusinessTableContext },
  chat: (request: Record<string, unknown>) => Promise<string>,
): Promise<string> {
  const messages = buildBusinessTableMessages(input);
  const raw = await chat({
    messages,
    temperature: 0.2,
    logTitle: `商务表格生成-${input.leaf.id}-${input.leaf.title}`,
  });
  return normalizeBusinessTableMarkdown(raw);
}
