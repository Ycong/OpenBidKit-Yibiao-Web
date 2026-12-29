// 商务模板槽位分类提示词（移植自桌面 businessAndRuleValidatorTool.buildUnifiedSlotClassificationGuide
// 与 templateFillRule.buildBusinessTemplateFillPrompt 的 template 部分）。
//
// Web 端在抽取商务模板时，把 scan-template-fields 产出的带定位号模版正文与候选清单交给 LLM，
// 一次性输出槽位分类 JSON（fields / ignored_candidate_ids / positions / removals / headings /
// repeats / table_expansions）；填写取值由后续「填写商务模板字段」对话框完成，不在本阶段输出 fill。

import type { BidTemplateCandidate, BidTemplateChapterMeta } from './bidTemplateClassification';
import { buildBidTemplateSpecialGuides } from './bidTemplateGuides';

export interface BidTemplatePromptContext {
  projectOverview?: string;
  responseFileRequirements?: string;
  globalFacts?: string;
  /** 资信库事实（公司基本信息/资质/员工/业绩），用于字段命名与证据来源判断。 */
  credentialFacts?: string;
  outline?: Array<{ id: string; title: string; contentMode?: string }>;
}

export interface TemplateChapterBlock {
  chapterId: string;
  title: string;
  text: string;
}

export const COMMON_ENTITY_NAMING_RULE = '常见跨章公共实体的默认称谓（原文无特殊区分时统一采用）：本招标项目 subject 写“本项目”，名称用“项目名称”“项目编号”“项目包号”；投标单位 subject 写“投标人”，名称用“投标人名称”“投标人地址”等（制造商等第三方企业写其具体主体）；法定代表人与授权委托代表 subject 分别写“法定代表人”“投标人代表”，名称统一用“法定代表人…”“投标人代表…”；各表单通用投标签署/落款日期统一用“投标日期”（subject 写“投标人”，第三方证明出具日期等独立日期按实际主体区分）。';

const CHAPTER_HEADER_PATTERN = /^【章节\s*([^：】]*)[：】]\s*(.*)$/;

/** 把 scan-template-fields 产出的模版正文按「【章节 id：标题】」拆成章节块（无章节头时返回空数组）。 */
export function splitTemplateTextByChapter(templateText: string): TemplateChapterBlock[] {
  const lines = String(templateText || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: TemplateChapterBlock[] = [];
  let current: TemplateChapterBlock | null = null;
  for (const line of lines) {
    const match = line.match(CHAPTER_HEADER_PATTERN);
    if (match) {
      current = { chapterId: match[1].trim(), title: match[2].trim(), text: `${line}\n` };
      blocks.push(current);
      continue;
    }
    if (current) current.text += `${line}\n`;
  }
  return blocks;
}

/** 统一挖槽与格式清理规范（移植自桌面 buildUnifiedSlotClassificationGuide，去掉资信库图片说明）。 */
export function buildSlotClassificationGuide({ allowRuleFillBy }: { allowRuleFillBy: boolean }): string {
  const fillByNote = allowRuleFillBy
    ? '`fill_by` 取 `"rule"`（规则和页码章节中按招标文件逐条列出的表格待填格，或无现成表格时用 `op="table"` 指定的新建表格位置）、`"ai"`（本章表外普通项目/企业/落款待填项，后续由 AI 或用户在字段对话框填写）或 `"manual"`（仅限签字、签名、签章、手印、仅需盖章位置）。'
    : '`fill_by` 只能取 `"ai"` 或 `"manual"`：所有文字、勾选、择一及证件/报告/证明图片附件统一填 `"ai"`（后续由 AI 或用户在字段对话框填写/上传）；`"manual"` 只用于签字、签名、签章、手印和仅需盖章的位置（严禁使用 `"rule"`）。';
  const ruleLines = allowRuleFillBy
    ? '\n     - 规则表单元格内的文字占位同样支持 `op="span"` / `op="insert"` 并设为 `fill_by="rule"`；\n     - `op="table"`：规则和页码章节无现成表格时，指向编制说明顶层段落（或标题段）新建规则表，对应字段设 `fill_by="rule"`。'
    : '';
  return `### 模版正文读法与 \`template\` 槽位定义规范
1. **通读模版正文与候选清单**：
   - 正文每行格式为 \`定位号  文字\`：\`〔c_…〕\` 为预扫描识别的通用格式初始候选（下划线、空单元格、表格纯省略号与空数据样板行纯数字序号、标签后空位、勾选项等），\`〔c_…：原文〕\` 为覆盖该原文的候选，\`␣\` 表示连续空格中的一个空格，\`⇥\` 表示制表符，\`⏎\` 表示段内换行（锚点可省略），标有 \`〔不可标记〕\` 的段落不能补充位置或删除文字；每章首行给出 \`chapter_id\` 与默认标题段。定位号中 b 为正文块号，.r/.c 为表格行号和行内第几个单元格，.p 为单元格内第几段，.s 为内容控件内第几块，.x 为文本框，.n 为其他容器内第几个子元素。
   - **候选全覆盖硬要求**：候选清单 \`candidates\` 中列出的每一个 \`candidate_id\`，必须且只能归入 \`fields[*].candidate_ids\` 或 \`ignored_candidate_ids\` 之一（纯标题空壳章无候选时填 \`"fields": [], "ignored_candidate_ids": []\`）。
2. **补充槽位 \`positions\`（查漏补缺，解决普通空格、括号提示、缺失附件位）**：
   - 预扫描只识别通用视觉格式，不按业务关键词猜测；只为本轮需要填入信息、标待填写、挂载证明或人工签章的位置（例如 \`￥␣␣␣元\` 这类无下划线普通空格、\`（填写…）\` / \`（姓名）\` 等非下划线括号提示、标签后无空位、写有“复印件附后/粘贴扫描件”等材料说明的附件位置）补充 \`positions\` 并归入 \`fields\`；确定留空的不适用区域不要额外建槽，更不得用 \`op="span"\` 覆盖原表固定文字（如 \`第至页\`）后再标 \`blank\` 清空导致原句残缺：
     - \`op="span"\`：替换一段原文或普通空格（如 \`{"id":"p1","at":"b12","op":"span","before":"￥","text":"␣","after":"元"}\`；连续空格 \`␣\` 或下划线 \`_\` 不论多少个只写一个，程序自动整段匹配）；拆散的“____年__月__日”将原候选放入 \`ignored_candidate_ids\` 后用 \`span\` 合并为一个日期字段（如 \`"text":"_年_月_日"\` 或 \`"␣年␣月␣日"\`）；空位后紧接重复词尾（如 \`_项目\`）用 \`span\` 一并包入字段避免填出“项目项目”；**原文已有固定标签（如 \`地址：\`、\`电话：\`）时不要用 \`span\` 把标签一起替换进字段值，应保留原标签改用 \`op="insert"\` 在冒号后插空位**；
     - \`op="insert"\`：无空位处插入（\`before\` 表示插在该文本之后，\`after\` 表示插在该文本之前，唯一定位，不写 \`text\`）；
     - \`op="choose"\`：从原文并列备选中择一（如封面 \`正本（副本）\`，\`text\` 覆盖备选原文，\`options\` 照抄各备选项）；
     - \`op="attachment"\`：在写有材料名称或“附后/粘贴”说明的单元格或段落（\`at\`）之后插入图片附件槽（纯标题空壳章 \`title_only=true\` 不要补 \`attachment\`，这类章无需补充位置）；${ruleLines}
   - 补充位置的 \`id\` 用 \`p1\`、\`p2\`… 命名，不得与候选 id（\`c_…\`）重复；每个补充位置都必须被某个字段的 \`candidate_ids\` 引用，未使用的不要写进 \`positions\`。
3. **清理格式说明 \`removals\` 与章节标题 \`headings\`**：
   - \`removals\`：导出时需删除的非投标格式说明文字（如空位旁 \`（姓名）\` 提示、\`以下为格式要求\` 等不写 \`kind\`；章节标题前原有的 \`附件1：\`、\`格式二\`、\`一、\` 等原有编号写 \`"kind": "heading-number"\`）。**保守删改原则**：法定声明正文、承诺条款、致函抬头、表注一律保留，严禁把声明句中的谓语或关键否定/肯定词删掉！
   - \`headings\`：默认标题段正确时不必填写；默认标题段误认了长说明句或无合适短标题段时写 \`{"chapter_id":"章节ID","at":"正确顶层段落定位号或null"}\`。
4. **字段命名与列表动态扩行（\`fields\` / \`table_expansions\` / \`repeats\`）**：
   - 每个字段写 \`{"name":"主体+属性","subject":"所属对象完整称谓","fill_by":...,"candidate_ids":["c_...或p_..."]}\`（单个合并附件位需连放多张图时才用 \`parts\` 拆分；同一字段多处位置合并写在同一个字段的 \`candidate_ids\` 中，字段名在 \`fields\` 中唯一）。
   - ${COMMON_ENTITY_NAMING_RULE}
   - ${fillByNote}
   - **多行清单表与自动动态扩行**：表格同一列各数据行使用**同一个字段名**（表名或行主体 + 列名，不加行号）。若原 Word 表格预印的数据空行数少于实际要填的数据条数（例如原表只印了 1 行空行 \`row=2\`，实际需填 23 行 \`row=2..24\`）：你只需将原表已有的样板数据行（空数据样板行首列的纯数字序号如 \`1\` 已由预扫描标出候选，直接归入“序号”列字段；若因同行预印其他文字未自动标出则用 \`op="span"\` 补建）归类为列字段，也可显式声明 \`table_expansions: [{"table_id":"t...","template_row":2,"row_count":23}]\`，程序会自动将样板行无损克隆扩展至所需行数并保留表底合计/签章行。
   - 段落式重复条目（如“1. 标的…”“2. 标的…”）在 \`repeats\` 中标出各条起止定位号（每条 \`from\` 与可选 \`to\`，至少两条），未使用的多余示例条目导出时自动删除。`;
}

function summarizeContext(context: BidTemplatePromptContext | undefined): string {
  if (!context) return '';
  const sections: string[] = [];
  const overview = String(context.projectOverview || '').trim();
  if (overview) sections.push(`【项目概述】\n${overview.slice(0, 2500)}`);
  const requirements = String(context.responseFileRequirements || '').trim();
  if (requirements) sections.push(`【响应文件要求】\n${requirements.slice(0, 3500)}`);
  const facts = String(context.globalFacts || '').trim();
  if (facts) sections.push(`【全局事实】\n${facts.slice(0, 2500)}`);
  const credentialFacts = String(context.credentialFacts || '').trim();
  if (credentialFacts) sections.push(`【企业资信库事实（字段命名与附件证据只能引用这些真实记录）】\n${credentialFacts.slice(0, 3500)}`);
  const outline = Array.isArray(context.outline) ? context.outline.filter((item) => item && item.title) : [];
  if (outline.length) {
    sections.push(`【投标目录】\n${outline.slice(0, 120).map((item) => `${item.id} ${item.title}${item.contentMode ? `（${item.contentMode}）` : ''}`).join('\n')}`);
  }
  return sections.join('\n\n');
}

function compactCandidates(candidates: BidTemplateCandidate[]): Array<Record<string, unknown>> {
  return candidates.map((candidate) => {
    const item: Record<string, unknown> = { candidate_id: String(candidate.candidate_id || '').trim() };
    if (candidate.kind) item.kind = candidate.kind;
    if (candidate.chapter_id) item.chapter_id = candidate.chapter_id;
    if (candidate.text) item.text = candidate.text;
    if (candidate.context) item.context = candidate.context;
    if (candidate.suggested_name) item.suggested_name = candidate.suggested_name;
    if (candidate.table_id) item.table_id = candidate.table_id;
    if (candidate.row_number !== undefined && candidate.row_number !== null) item.row_number = candidate.row_number;
    if (candidate.column_number !== undefined && candidate.column_number !== null) item.column_number = candidate.column_number;
    if (Array.isArray(candidate.options) && candidate.options.length) item.options = candidate.options;
    return item;
  });
}

export interface BuildClassificationMessagesInput {
  templateText: string;
  candidates: BidTemplateCandidate[];
  chapters: BidTemplateChapterMeta[];
  context?: BidTemplatePromptContext;
  groupIndex?: number;
  groupCount?: number;
}

/** 构造商务模板槽位分类的 system + user 消息。 */
export function buildBidTemplateClassificationMessages(
  input: BuildClassificationMessagesInput,
): Array<{ role: 'system' | 'user'; content: string }> {
  const { templateText, candidates, chapters, context, groupIndex, groupCount } = input;
  const allowRuleFillBy = chapters.some((chapter) => chapter.rule_page === true);
  const guide = buildSlotClassificationGuide({ allowRuleFillBy });
  const chapterSummary = chapters.map((chapter) => ({
    chapter_id: String(chapter.id || ''),
    title: chapter.title,
    auto_fill: chapter.auto_fill !== false,
    ...(chapter.rule_page ? { rule_page: true } : {}),
    ...(chapter.content_mode ? { content_mode: chapter.content_mode } : {}),
    ...(chapter.rule_basis ? { rule_basis: chapter.rule_basis } : {}),
    ...(chapter.source ? { source: chapter.source } : {}),
  }));
  const contextText = summarizeContext(context);
  const groupNote = groupCount && groupCount > 1 ? `（第 ${groupIndex || 1}/${groupCount} 组章节）` : '';
  const specialGuides = buildBidTemplateSpecialGuides(chapters);
  const user = [
    `请通读下面的投标文件商务章节模版正文${groupNote}与初始候选，一次性完成「语义挖槽与格式说明清理」，输出槽位分类 JSON。`,
    '本阶段只做槽位分类（不输出填写取值）；所有输入材料已直接附在下方，无需调用工具或读取文件。',
    '',
    '## 输入材料',
    `### 章节信息（${chapters.length} 章）`,
    '```json',
    JSON.stringify(chapterSummary, null, 2),
    '```',
    '',
    `### 初始候选清单（candidates，共 ${candidates.length} 个）`,
    '```json',
    JSON.stringify(compactCandidates(candidates), null, 2),
    '```',
    ...(contextText ? ['', '### 项目背景资料', contextText] : []),
    '',
    '### 模版正文（带定位号、连续空格符号 ␣ 和预扫描初始候选 〔c_…〕）',
    '```text',
    String(templateText || '').trim(),
    '```',
    '',
    guide,
    '',
    ...(specialGuides ? [specialGuides, ''] : []),
    '## 输出 JSON 结构（只输出一个 JSON 对象，禁止 Markdown 代码块、注释与额外文字；禁止未声明属性与空字符串 ""）',
    '```json',
    JSON.stringify({
      fields: [
        { name: '项目名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c_1'] },
        { name: '法定代表人签字', subject: '法定代表人', fill_by: 'manual', candidate_ids: ['c_2'] },
      ],
      ignored_candidate_ids: [],
      positions: [
        { id: 'p1', at: 'b12', op: 'span', before: '￥', text: '␣', after: '元' },
      ],
      removals: [
        { at: 'b5', text: '附件1：', kind: 'heading-number' },
      ],
      headings: [
        { chapter_id: '2', at: 'b9' },
      ],
      repeats: [
        { entries: [{ from: 'b20' }, { from: 'b21', to: 'b22' }] },
      ],
      table_expansions: [
        { table_id: 't3', template_row: 2, row_count: 10 },
      ],
    }, null, 2),
    '```',
    '说明：headings / repeats / table_expansions 没有内容时分别输出空数组；positions 与 removals 同理。',
    '再次强调：每个候选 candidate_id 必须且只能出现在 fields[*].candidate_ids 或 ignored_candidate_ids 中；补充位置的 id 不得与候选 id 重复，且每个补充位置都必须被某个字段引用。',
  ].filter((line) => line !== undefined).join('\n');

  return [
    {
      role: 'system',
      content: '你是专业的投标文件商务模板槽位分析专家，严格依据给定模版正文与候选清单做语义挖槽与格式清理，不虚构定位号、候选 id 或原文内容。只输出符合要求的 JSON 对象。',
    },
    { role: 'user', content: user },
  ];
}
