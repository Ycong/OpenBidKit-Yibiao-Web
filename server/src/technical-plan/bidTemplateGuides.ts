// 商务模板“专项指南”（Web 版，等价替代桌面 orchestrator.wasm 中按 contentMode 下发的提示词片段）。
//
// 桌面把专项规则编译进 orchestrator.wasm，按 ruleId（contentMode）返回执行规则与提示词；
// Web 不自带 wasm，这里用 TS 常量与纯函数按章节的 content_mode 拼接等价指南，注入：
//   - 商务模板槽位分类 / 字段抽取提示词（buildBidTemplateClassificationMessages）
//   - 槽位分类校验修复提示词（repairBidTemplateClassification 复用基础消息）
//   - 规则表 AI 编制与修复提示词（buildRuleTableGenerationMessages / buildRuleTableRepairMessages）
// 内容来源：桌面 contentRules/builtinCategories/templateFillRule.cjs、rulePageRule.cjs、
// outlineFormatExtraction.cjs 的 13 类 content_mode 口径，以及 a61eaafc/51b976d5/669caa8c 的
// 选填留空、仅标题附文件章节、清单表未使用行留空约束。

import type { BidTemplateChapterMeta } from './bidTemplateClassification';

/** 抽取后作为“程序自动填写”章节的 content_mode（对齐桌面 isAutoFillTemplateMode）。 */
export const BID_TEMPLATE_AUTO_FILL_MODES = new Set<string>([
  'template-fill',
  'rule-page',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'energy-eco-list',
]);

/** 由系统商务表格/报价流程整表生成的 content_mode（模板抽取只保留表外固定信息槽位）。 */
export const BID_TEMPLATE_PRICING_MODES = new Set<string>([
  'priced-boq',
  'itemized-pricing',
  'bid-opening-summary',
]);

export const BID_TEMPLATE_CONTENT_MODE_LABELS: Record<string, string> = {
  'template-fill': '通用模板填写',
  'bid-letter': '投标书/投标函',
  'policy-declaration': '政策类声明函',
  'product-config-list': '投标产品配置清单',
  'priced-boq': '已标价工程量清单',
  'bid-opening-summary': '开标一览表',
  'itemized-pricing': '开标分项一览表',
  'energy-eco-list': '节能环保清单',
  'rule-page': '规则和页码',
  'manual-fill': '人工填写',
  'engineering-appendix': '工程附表',
  'directory-generate': '目录生成',
  'ai-generate': '通用AI生成',
};

export function normalizeBidTemplateContentMode(value: unknown): string {
  return String(value ?? '').trim();
}

export function isBidTemplateAutoFillMode(value: unknown): boolean {
  return BID_TEMPLATE_AUTO_FILL_MODES.has(normalizeBidTemplateContentMode(value));
}

function compact(text: string): string {
  return String(text || '').trim();
}

/**
 * 单个 content_mode 的专项指南。未列出的 content_mode 返回空字符串（仍按通用规范处理）。
 */
export function buildBidTemplateModeGuide(contentMode: unknown): string {
  const mode = normalizeBidTemplateContentMode(contentMode);
  switch (mode) {
    case 'template-fill':
      return [
        '#### 通用模板填写（template-fill）',
        '- 本章涵盖全部商务、资格审查与资信证明材料：既有固定表单（授权委托书、承诺书、声明函、人员简历表、业绩表、产品配置表等），也有招标文件仅给章节标题、要求附证照/财务报告/纳税社保证明/信用记录/资质认证/检测报告或自行出具商务声明的空白章。',
        '- 有预印表单、下划线、空单元格或“附后/粘贴扫描件”说明：按位置语义命名并建槽，`fill_by="ai"`；所有证件、报告、纳税社保证明、信用截图、资质检测报告等附件一律 `fill_by="ai"`（后续从资信库图片选择或标记待补充），不要标成 `manual`。',
        '- `fill_by="manual"` 只用于签字、签名、签章、手印、仅需盖章的位置；即使旁边标了盖章提示，只要内容是资信库/招标文件可提供的文字，也按 `ai` 处理。',
        '- **仅标题附文件章节不补附件槽**：原章除标题（及空段）外没有预印具体材料粘贴提示语、只要求投标人自行附材料时，不要用 `op="attachment"` 或 `op="span"` 凭空补槽，保持原文，由后续填写/生成流程按招标要求从资信库补齐；也不要把章节标题或“以下为格式要求”等说明句当作字段。',
        '- **选填留空边界**：原表或招标文件明确写“如不适用可不填 / 若无则无需填写以下内容”的选填区域可以建槽，但不得据此删除声明正文或把必填实质性字段（企业基础信息、法定代表人/授权代表、项目信息、必填业绩人员与报价）当作可留空项；是否留空由后续填值阶段按 `blank` 规则判定，本阶段仍按常规建槽。',
        '- 多张图片组成的材料：若原模板已为各部分分设独立位置，则每个位置各建一个附件字段（不要用 `parts` 合并）；仅当单个合并位置内需要连放多张不同图片（或招标写明数量的同类多份材料）时才用 `parts` 拆分，至少两项且部分名称不同。',
      ].join('\n');
    case 'bid-letter':
      return [
        '#### 投标书/投标函（bid-letter）',
        '- 本章是向采购人或代理机构正式提交报价、工期/交货期、投标有效期及法定响应承诺的独立函件（投标书、投标函、响应函、报价函等，含投标函附录）。',
        '- 按原句分别建立字段：项目名称、项目编号、投标人名称、投标总价（小写）、投标总价（大写）、工期/交货期、投标有效期、法定代表人/授权代表签字、投标日期等；签字与盖章位置 `fill_by="manual"`，其余 `ai`。',
        '- 投标总价小写与大写必须是两个独立字段，名称分别写“投标总价（小写）”“投标总价（大写）”；名称中不要重复原句已有的“人民币”“元”等模板固定单位词，避免填入后出现“元元”。',
        '- 不要改写或删除法定响应承诺正文；不要用 `span` 覆盖整段声明后再标空白。',
      ].join('\n');
    case 'policy-declaration':
      return [
        '#### 政策类声明函（policy-declaration）',
        '- 本章指政府采购政策扶持类的企业性质与规模专项声明或证明：中小企业声明函（中小微企业声明函）、残疾人福利性单位声明函、监狱企业证明/声明函等。',
        '- 企业规模（中型/小型/微型）、是否残疾人福利性单位、是否监狱企业等原文并列选项：按 `op="choose"` 或勾选项建槽，`options` 逐项照抄原文；从业人员、营业收入、资产总额等据实字段按原文标签命名，`fill_by="ai"`。',
        '- 声明正文与法定承诺（含否定/肯定谓语）一律保留；只有原表/招标明确写“如不适用可不填 / 若无则无需填写”的选填区域才允许后续留空。',
      ].join('\n');
    case 'product-config-list':
      return [
        '#### 投标产品配置清单（product-config-list）',
        '- 本章为不含单价/合价金额分解的所投货物或设备配置清单（产品名称、品牌、规格型号、制造商/产地、数量、单位、技术参数等）。',
        '- 表格同一列各数据行使用同一个字段名（“表名或行主体 + 列名”，不加行号）；序号、表头、固定说明等预印文字不是字段。',
        '- 原表空数据行少于实际条数时，用 `table_expansions: [{"table_id":"t…","template_row":2,"row_count":N}]` 声明动态扩行；未使用的原表样板行由导出/回填自动留空，不要为未使用行另建字段或删除表底合计/签章行。',
        '- 本类不使用 `fill_by="rule"`（`rule` 仅限 rule-page 的表格单元格/表格位置）；产品具体品牌型号由后续填值依据资信库与报价资料确定，这里只负责建槽。',
      ].join('\n');
    case 'energy-eco-list':
      return [
        '#### 节能环保清单（energy-eco-list）',
        '- 本章为政府采购节能产品、环境标志产品（环保产品）认证证书编号、获证产品金额及占投标总价比重的政策优惠明细。',
        '- 表内数据行按列同名命名（同 product-config-list），表外项目名称、投标人名称、日期、盖章按原句建槽；`rule` 仅限 rule-page，本章不用。',
        '- 属于非强制政策优惠、招标未要求必须填报且资信库无对应依据的选填明细，后续填值可留空（`blank`）；不得编造认证证书编号、获证金额或占比，也不要删除说明“如不适用可不填”的正文。',
      ].join('\n');
    case 'priced-boq':
    case 'itemized-pricing':
    case 'bid-opening-summary':
      return [
        `#### ${BID_TEMPLATE_CONTENT_MODE_LABELS[mode] || mode}（${mode}）`,
        '- 本章整表报价数据（分部分项/分项报价、单价、合价、总价、税率、下浮率、汇总等）由系统商务表格与报价流程按项目资料生成，不在本阶段逐格建 AI 字段。',
        '- 本阶段只为表外固定信息（项目名称、标段/包号、投标人名称、投标日期、盖章）和原表外确有填写说明的位置建槽；报价表格内的空数据行、空白样板行和金额格不要建成 `ai` 字段，也不要用 `fill_by="rule"`（`rule` 仅限 rule-page）。',
        '- 保留原表固定表头、序号、计量单位、合计/签章行；不要用 `span` 覆盖已印好的固定文字再标空白。',
      ].join('\n');
    case 'rule-page':
      return [
        '#### 规则和页码（rule-page）',
        '- 本章表格每行对应招标文件一条评审标准、资格条件或技术/商务条款（评分因素页码检索表、点对点应答表、偏离表等）。',
        '- **逐条列出的规则表**：表格数据行中需要我方填写的文字格/页码格（含空单元格、省略号格、空白样板行序号格），按列同名命名（如“评分因素”“应答内容”“页码”，不加行号），全部 `fill_by="rule"`；原表预印的序号、条款、评分标准等固定文字不是字段，不得用 `span` 覆盖或删除后再留空。',
        '- 章节没有现成表格、只有编制说明段落或标题时：用 `op="table"` 在说明段或标题段补充新建表位置（`at` 为该段定位号），字段 `fill_by="rule"`，`name` 写表格名称，`instruction` 抄写原编制说明全文。',
        '- 表外的项目名称、投标人名称、投标日期、签章等照常按原句建槽（文字 `ai`，签章 `manual`）；同一章既有规则表又有表外字段时两者都要覆盖。',
        '- 页码与证明材料红线：页码格只能由后续规则表编制按真实目录节点与真实资信证明材料定位；资信库/项目资料确无对应证明时不得指向无关技术正文凑页码，后续必须登记 `unresolved` 并保留 `【待填写：原因】` 提示。',
        '- 未使用的原表样板行、空行不额外建字段、不写进输出结果，由回填程序自动留空/删除；不要删除表底合计、签章或说明行。',
      ].join('\n');
    case 'manual-fill':
      return [
        '#### 人工填写（manual-fill）',
        '- 本章为无法通过资信库图文或商务表单编制的独立非标交付物（如外部专业软件导出的独立图纸册、实物样品或光盘介质提交确认单等）。',
        '- 原模板确有填写说明/空位时可以建槽，但 `fill_by` 一律 `manual`，由用户人工处理；不要声称能从资信库自动取得。',
        '- 没有可填写位置时保持原文，不要凭空补槽，也不要删除固定说明文字。',
      ].join('\n');
    default:
      return '';
  }
}

function chapterModeList(chapters: BidTemplateChapterMeta[]): Array<{ id: string; title: string; mode: string; ruleBasis?: string }> {
  const seen = new Set<string>();
  const list: Array<{ id: string; title: string; mode: string; ruleBasis?: string }> = [];
  for (const chapter of chapters || []) {
    const id = String(chapter?.id || '').trim();
    const mode = normalizeBidTemplateContentMode((chapter as { content_mode?: unknown; contentMode?: unknown })?.content_mode
      ?? (chapter as { contentMode?: unknown })?.contentMode);
    if (!mode) continue;
    const key = `${id}\u0000${mode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ruleBasis = String((chapter as { rule_basis?: unknown; ruleBasis?: unknown })?.rule_basis
      ?? (chapter as { ruleBasis?: unknown })?.ruleBasis ?? '').trim();
    list.push({ id, title: String(chapter.title || ''), mode, ...(ruleBasis ? { ruleBasis } : {}) });
  }
  return list;
}

/**
 * 按当前章节实际出现的 content_mode 汇总专项指南，并附章节-模式对照表，便于 AI 逐章套用。
 * 没有任何已知 content_mode 时返回空字符串，不影响旧提示词。
 */
export function buildBidTemplateSpecialGuides(chapters: BidTemplateChapterMeta[]): string {
  const list = chapterModeList(chapters);
  if (!list.length) return '';
  const modes = [...new Set(list.map((item) => item.mode))];
  const guideBlocks = modes
    .map((mode) => buildBidTemplateModeGuide(mode))
    .filter(Boolean);
  if (!guideBlocks.length) return '';
  const chapterLines = list
    .map((item) => `- 章节 ${item.id || '（无 id）'}《${item.title || '未命名'}》：content_mode=${item.mode}${item.ruleBasis ? `，rule_basis=${item.ruleBasis}` : ''}`)
    .join('\n');
  return [
    '## 章节类型专项指南（按本章 content_mode 选用）',
    '以下专项指南只适用于对应 content_mode 的章节；未列出的章节仍按前面的通用规范处理。不同模式冲突时，以章节自身的专项指南为准。',
    '### 本批章节与内容模式',
    chapterLines,
    '',
    guideBlocks.join('\n\n'),
  ].join('\n');
}

/** 规则表编制/修复专用红线（移植自桌面 rulePageRule.cjs 的条款应答、页码核验与产品绑定要求）。 */
export function buildRuleTableCompileGuide(ruleBasis?: string): string {
  const basis = compact(ruleBasis || '');
  return [
    '## 规则和页码编制专项指南',
    buildBidTemplateModeGuide('rule-page'),
    '',
    '### 条款应答、真实资信页码核验与具体产品型号绑定红线（极其重要）',
    '1. **逐条完整应答**：按每张表的标题、分段行、表注及章节 rule_basis 确定其应答招标文件哪一部分条款，按原文顺序逐条列出，不遗漏、不合并；原文写“详见××”时展开所引用的具体条款逐条应答。',
    '2. **证明材料页码真实性核验（严禁无证盲指技术正文凑页码）**：凡评分项或资格项要求提供证书、认证、检验检测报告、业绩合同、人员社保/学历/职称证明的，必须先核查下方提供的“企业资信库事实与证据”及项目资料；确有对应真实证明材料时才指向其所在章节的目录节点；资信库确实缺失该项证书/报告/业绩时，**严禁**将该行页码格指向无关技术方案正文凑数，必须把该格留空/写【待填写：原因】并在 `unresolved` 中登记 `table_id`/`slot`、`row`、`column`、`reason`。',
    '3. **技术点对点应答绑定我方具体产品**：只有项目资料给出我方所投具体品牌与规格型号时才写具体品牌型号；不得照抄招标文件“包括但不限于”“推荐品牌”“投标人须提供”“不低于/不少于（未给出我方确定值）”等提问口吻；资料未给出品牌型号时该格写【待填写：缺少已核定产品品牌型号】，并登记 `unresolved`。',
    '4. **未使用行留空**：只写有真实记录/内容的数据行，`from` 行必须从该表首条数据行起连续递增；用完后剩余的原表样板行、空行不要写入 `rows`，也不要写入 `unresolved`（回填程序会自动留空/删除）。整张表一条可用记录都没有时，只在 `unresolved` 登记首行，不得凭空编造整表内容。',
    '5. **选填留空边界**：仅当招标文件或原表填报说明明确“如不适用可不填 / 若无则无需填写”，或属非强制政策优惠明细且资信库无对应依据时，才允许该选填行/格留空并在 `unresolved` 中注明“选填留空及依据”；必填实质性字段（企业信息、人员、证书、业绩、报价、页码）缺失时一律写【待填写：原因】并登记 `unresolved`，严禁滥用留空掩盖缺件。',
    '6. **页码引用**：只能写 `{{YBPAGE:节点ID}}` 或 `{{YBPAGE:节点ID|text}}`，节点 ID 必须取自目录中真实存在的节点，多页写成多个独立标记并用顿号连接；严禁手写固定页码数字或编造节点 ID。',
    ...(basis ? [`7. 本批章节 rule_basis=${basis}：technical 表示应答技术要求/技术评分，business 表示应答商务要求/商务评分，both 表示技术商务合并应答。`] : []),
  ].join('\n');
}
