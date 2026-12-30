// 暗标 AI 复核的 Agent 编排（移植自桌面 blindCheckAgent.cjs 的复核阶段）。
// Web pi agent 通过动态工具接入 inspect-image；opencode 回退没有该工具，提示词会要求图片画面判 unknown。
import type { AgentService, AgentRunTaskPayload } from '../agent/types';
import { createInspectImageTool, type BlindCheckImageChatRequest } from './imageInspect';
import {
  parseDumpParagraphs,
  REVIEW_OUTPUT_FILE,
  REVIEW_SCHEMA,
  validateReviewOutput,
  type ReviewContext,
  type ReviewValidationIssue,
  type ReviewValidationResult,
} from './review';
import type { BlindCheckDumpImage, BlindCheckFindingGroup, BlindCheckPreset, BlindCheckReview } from './types';

const TENDER_FILE = '招标文件.md';
const PRESET_FILE = '格式要求.json';
const CHECK_RESULT_FILE = '程序检查结果.json';
const DUMP_FILE = '标书正文.txt';
const MAX_AGENT_ITEMS = 30;
const AGENT_TIMEOUT_MS = 12 * 60 * 1000;

export interface ReviewAgentDump {
  text: string;
  images?: BlindCheckDumpImage[];
}

export interface ReviewAgentRunInput {
  groups: BlindCheckFindingGroup[];
  dump: ReviewAgentDump;
  preset: BlindCheckPreset;
  tenderText: string;
  tenderName: string;
  projectName?: string;
  pageCount?: number | null;
  docxPath?: string;
  inspectImageChat?: (request: BlindCheckImageChatRequest) => Promise<string>;
  agentService?: AgentService;
  signal?: AbortSignal;
  onActivity?: (message: string) => void;
}

export interface ReviewAgentRunResult {
  review: BlindCheckReview;
  warnings: ReviewValidationIssue[];
}

export function groupsForAgent(groups: BlindCheckFindingGroup[]): Array<Record<string, unknown>> {
  return groups.map((group) => {
    const items = group.items || [];
    const list = group.candidate ? items : items.slice(0, MAX_AGENT_ITEMS);
    return {
      id: group.id,
      rule: group.ruleTitle,
      category: group.category,
      severity: group.severity,
      message: group.message,
      candidate: group.candidate,
      count: group.count,
      hint: (group.samples || []).map((sample) => sample.hint).find(Boolean) || '',
      items: list.map((item, index) => ({
        index,
        target: item.locator || '',
        where: item.where,
        text: item.text,
        detail: item.detail,
      })),
      ...(!group.candidate && group.count > MAX_AGENT_ITEMS ? { more: group.count - MAX_AGENT_ITEMS } : {}),
    };
  });
}

export function presetForAgent(preset: BlindCheckPreset): Record<string, unknown> {
  return {
    presetName: preset.name,
    profile: preset.profile,
    ...(preset.source ? {
      source: {
        tenderName: preset.source.tenderName,
        fields: Object.fromEntries(Object.entries(preset.source.fields || {}).map(([key, item]) => [key, { value: item.value, evidence: item.evidence }])),
        manual: preset.source.manual || [],
        unspecified: preset.source.unspecified || [],
      },
    } : {}),
  };
}

function buildReviewPrompt(input: { hasTender: boolean; tenderName: string; pageCount: number | null; candidateCount: number; projectName?: string; canInspectImages: boolean }): string {
  const tenderLine = input.hasTender
    ? `- ${TENDER_FILE}：招标文件全文（${input.tenderName}）。`
    : `- 本次没有招标文件全文（当前项目未保存招标文件正文，预设也没有出处），招标要求只能以 ${PRESET_FILE} 里的格式配置为准；不要凭空编造招标条款。`;
  return `你是暗标（技术标匿名评审）合规复核员。程序已经按格式预设逐条检查过这份投标文件，你的任务是对照招标要求做第二轮复核：补上程序查不出的问题，判定程序拿不准的候选问题，并逐条列出招标文件对技术暗标的要求是否满足。只阅读材料、只写复核结果，不修改标书。

当前项目：${input.projectName || '未命名'}

当前工作目录里的材料：
${tenderLine}
- ${PRESET_FILE}：程序检查使用的格式预设与档案（profile）；如有 source 字段，还包含从招标文件提取的要求及原文依据。
- ${CHECK_RESULT_FILE}：程序查出的问题，按组列出，id 为 g 编号；candidate 为 true 的是候选问题（本次共 ${input.candidateCount} 组），程序只能初筛，需要你判定。items 是带段落编号（target）的定位，序号 index 从 0 起。
- ${DUMP_FILE}：待检标书逐段文本，每行以段落编号开头（p 正文段落，t 表格单元格，hdr/ftr 页眉页脚，fn/en 脚注尾注，tb 文本框）。开头列出分节、页码和页眉页脚，文末是图片清单（img 编号）。行内〔〕里是程序加的标注（标题级别、目录、域、文本框、分页分节等），不是标书原文。文件较长，请分段 read 或按关键词 grep。
- 文档属性记录的页数：${input.pageCount ? `${input.pageCount} 页（Word / WPS 最后一次保存时统计，可能与实际排版略有出入）` : '没有记录'}。

可用工具：read / write / edit / bash / grep / find / ls / json-validation${input.canInspectImages ? ' / inspect-image' : ''}。不要调用 ask-user；不要联网；只读写当前工作目录。
${input.canInspectImages
    ? `图片：图片清单里的编号（img 编号）可用 inspect-image 查看画面，参数 image 写编号，question 可选写需要重点确认的内容。需要判断图表文字、截图、徽标、印章或彩色/黑白时调用它；工具返回描述后，把画面里的文字或标志作为 location 的 image_part=content 摘录。如果工具提示无法查看（例如未开启多模态或格式不支持），相关条款判 unknown 并说明需要人工查看。`
    : '注意：本次无法查看图片画面（没有 inspect-image 工具），图片相关要求（画面里的文字、徽标、印章等）判 unknown，并在 explanation 说明需要人工查看图片；不要编造画面内容。'}

工作步骤：
1. 找出招标文件对技术暗标（施工组织设计、技术标）的全部要求：用 grep 搜"暗标""技术标""施工组织设计""页码""页数""页眉""字体""行距""模块""评分""否决"等关键词，读完相关章节，包括投标人须知前附表、正文要求、否决投标条款和评标办法里的评审模块或评分项。同一要求在两处表述不同时以前附表为准，并在说明里写明差异。没有招标文件全文时跳过本步，仅依据预设中的要求。
2. 读程序检查结果，了解程序已经确定的问题。
3. 通读标书正文，逐条对照要求。重点核查程序做不到的：
   - 身份信息：投标人名称、人员姓名、以往工程名称、业绩、荣誉、企业标准或编号、徽标等可识别投标人的内容；
   - 标书写的工程名称、建设内容是否与本次招标一致（写成别的工程会被视为出现以往工程名称）；
   - 工期、页数等招标文件规定了限值的数值，按限值方向判断：承诺优于限值（工期更短、页数更少）不算违规，只有超出限值才判不符合；招标文件明确要求必须等于某值时才要求相同；
   - 章节是否按招标文件的评审模块编排，是否要求各模块分别成文件、各自编页码。标书是一个文件、页码通篇连续或只在个别位置重新编号，就说明没有按模块分别成文件、各自编页码；
   - 页码、页数上限、目录、标题序号、空白页等结构要求；
   - 图片：${input.canInspectImages ? '先看图片清单里的名称和替代文字；需要看画面时调用 inspect-image，根据返回的画面内容判断。' : '只能依据图片清单里的名称和替代文字；需要看画面才能判断的判 unknown/uncertain，并说明需人工查看。'}
4. 对每个候选问题下结论（verdict）：problem 确实违反要求；not_problem 不违反（例如是招标人、监理等第三方单位，或是正常的技术表述）；uncertain 无法确定，需要人工确认。可以按整组判定（id 写 g 编号），也可以逐条判定（id 写「g编号#条目序号」，如 g5#2）；每个候选问题都要有结论。
5. 把结果写入 ${REVIEW_OUTPUT_FILE}，然后调用 json-validation 校验，只传 {"file_path":"${REVIEW_OUTPUT_FILE}"}。

${REVIEW_OUTPUT_FILE} 的结构：
{
  "summary": "一两句话总结复核结论",
  "clauses": [{ "id": "c1", "requirement": "要求概括", "basis": "招标文件原文摘录", "status": "pass|fail|unknown", "explanation": "判断依据", "issues": ["g3", "a1"] }],
  "candidates": [{ "id": "g5", "verdict": "problem|not_problem|uncertain", "reason": "理由" }],
  "issues": [{ "id": "a1", "title": "一句话结论", "severity": "high|medium|low", "category": "privacy|structure|page|paragraph|font|text|table|consistency|image", "basis": "招标文件原文摘录", "detail": "具体说明", "suggestion": "修改建议", "locations": [{ "target": "p59", "text": "标书原文摘录" }, { "target": "img3", "text": "图片里的文字", "image_part": "alt|content" }] }]
}

要求：
- clauses 覆盖招标文件对技术暗标的每一条要求（格式、匿名、页码页数、评审模块、制作工具或加密等），同一句里的多项要求可以合并为一条。status：pass 符合；fail 不符合；unknown 无法判断，只用于标书文件本身确实看不出来的事项（例如是否加密、在交易平台如何导入、打印后的视觉效果、需要看图片但无法查看），explanation 写明原因。分节、页码编号、章节编排、是否分成多个文件等能从标书结构直接看出的要求，按标书现状判 pass 或 fail，不要以"实际提交时可能另行处理"为由判 unknown。判为 fail 时 issues 列出对应的问题编号：程序已查出的写 g 编号，你补充的写 a 编号。
- basis 逐字摘录原文（10～120 字，不改写、不拼接）；没有招标文件全文时，basis 写预设中对应的要求描述。
- issues 只写确实违反要求、且程序没有查出的问题，不重复程序检查结果里已有的问题。无法确定的事项只在对应条款写 unknown 并说明原因，不要写成 issues。severity：可识别投标人身份、可能导致否决投标的为 high；明确违反格式或结构要求的为 medium；建议性质的为 low。
- locations.target 写段落编号或图片编号；text 从 ${DUMP_FILE} 该行逐字摘录 2～80 字原文，不含行首编号和〔〕标注；段落本身不足 2 个字时整段摘录。图片位置必须写 image_part：摘录的是图片名称或替代文字写 alt${input.canInspectImages ? '，摘录的是通过 inspect-image 看到的画面文字或标志写 content' : '（画面内容因无法查看不要写 content）'}。涉及多处时逐处列出（最多 30 处），同类问题合并为一条。全文性质的问题 locations 写空数组。
- 只依据材料下结论，不猜测；拿不准的写 unknown 或 uncertain，并说明需要人工确认什么。没有招标文件全文且没有发现明确问题时，issues 和 clauses 可以为空数组，但必须写出 summary。
- 不修改任何材料文件，不调用 ask-user。全部完成后，用不超过 100 字说明复核结论。`;
}

export function normalizeReviewWarnings(issues: ReviewValidationIssue[]): string[] {
  return issues.map((issue) => issue.message);
}

/** 调 Web Agent 运行复核，返回经过校验与合并的复核结果；阻塞错误由 validateOutput 抛给 Agent 重试。 */
export async function runBlindCheckReviewAgent(input: ReviewAgentRunInput): Promise<ReviewAgentRunResult> {
  const agentService = input.agentService;
  if (!agentService?.runTask) throw new Error('AI Agent 服务未初始化，无法运行复核');
  const dumpText = String(input.dump?.text || '');
  if (!dumpText.trim()) throw new Error('标书正文导出为空，无法进行 AI 复核');
  const checkGroups = input.groups || [];
  const candidateCount = checkGroups.filter((group) => group.candidate).length;
  const hasTender = Boolean(input.tenderText.trim());
  const paragraphs = parseDumpParagraphs(dumpText);
  const imageIds = new Set((input.dump.images || []).map((image) => String(image.id || '')).filter(Boolean));
  const referenceText = hasTender
    ? input.tenderText
    : [
      ...Object.values(input.preset.source?.fields || {}).map((item) => item.evidence || ''),
      ...(input.preset.source?.manual || []),
    ].join('\n');
  const context: ReviewContext = {
    groups: checkGroups,
    paragraphs,
    imageIds,
    referenceText,
    hasTender,
    manualItems: input.preset.source?.manual || [],
  };
  const files: AgentRunTaskPayload['files'] = [
    { path: PRESET_FILE, content: JSON.stringify(presetForAgent(input.preset), null, 2) },
    { path: CHECK_RESULT_FILE, content: JSON.stringify(groupsForAgent(checkGroups), null, 2) },
    { path: DUMP_FILE, content: dumpText },
  ];
  if (hasTender) files.push({ path: TENDER_FILE, content: input.tenderText });
  const canInspectImages = Boolean(input.inspectImageChat && input.docxPath && (input.dump.images || []).length);
  const prompt = buildReviewPrompt({
    hasTender,
    tenderName: input.tenderName,
    pageCount: input.pageCount ?? null,
    candidateCount,
    projectName: input.projectName,
    canInspectImages,
  });
  const result = await agentService.runTask({
    title: '暗标合规 AI 复核',
    prompt,
    files,
    output_file: REVIEW_OUTPUT_FILE,
    timeout_ms: AGENT_TIMEOUT_MS,
    max_retries: 1,
    signal: input.signal,
    json_validation_schemas: { [REVIEW_OUTPUT_FILE]: REVIEW_SCHEMA as unknown as object },
    ...(canInspectImages ? {
      create_tools: ({ Type, workspaceDir }: { Type: any; workspaceDir: string }) => [
        createInspectImageTool({
          Type,
          workspaceDir,
          docxPath: input.docxPath as string,
          images: input.dump.images || [],
          chat: input.inspectImageChat as (request: BlindCheckImageChatRequest) => Promise<string>,
        }),
      ],
    } : {}),
    validateOutput: (candidate) => {
      const validation: ReviewValidationResult = validateReviewOutput(candidate.output_content || '', context);
      const blocking = validation.issues.filter((issue) => issue.severity === 'blocking');
      if (blocking.length || !validation.value) {
        throw new Error(blocking.map((issue) => issue.message).slice(0, 8).join('\n') || '复核结果校验失败');
      }
      return validation;
    },
    onActivity: (event) => {
      if (event.visible === false || !event.message) return;
      input.onActivity?.(event.message);
    },
  });
  if (!result.success) {
    if (result.status === 'busy') throw new Error('AI Agent 正在处理其他任务，请稍后重试');
    throw new Error('AI 复核任务未成功完成');
  }
  const validation = (result.validation_result as ReviewValidationResult | null) || validateReviewOutput(result.output_content || '', context);
  if (!validation.value) {
    throw new Error(validation.issues.map((issue) => issue.message).slice(0, 8).join('；') || 'AI 复核结果未通过校验');
  }
  return {
    review: {
      ...validation.value,
      hasTender,
      tenderName: input.tenderName,
    },
    warnings: validation.issues,
  };
}
