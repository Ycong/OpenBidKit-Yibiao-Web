// 暗标 AI 修复的 Agent 编排（移植自桌面 blindCheckAgent.cjs 的修复阶段）。
// Web 每次修复新建 Agent 会话，不续接检查阶段的会话；检查、复核材料都写入新会话文件。
// 工具提供文字级修改、复查与图片画面查看；图片画面内容仍无法文字级修改，由 Agent 留给人工。
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentService, AgentRunTaskPayload } from '../agent/types';
import type { OpenXmlHelperService } from '../openxml/service';
import { mapReport, type MappedBlindCheckReport } from './report';
import { createInspectImageTool, type BlindCheckImageChatRequest } from './imageInspect';
import {
  buildOpenItems,
  DISPOSITION_OUTPUT_FILE,
  DISPOSITION_SCHEMA,
  newProblemGroups,
  validateDispositionOutput,
} from './review';
import { groupsForAgent, presetForAgent } from './reviewAgent';
import type {
  BlindCheckDisposition,
  BlindCheckDumpImage,
  BlindCheckFindingGroup,
  BlindCheckFixEdit,
  BlindCheckPreset,
  BlindCheckProfile,
  BlindCheckReview,
} from './types';

export const OPEN_ITEMS_FILE = '待处理问题.json';
export const FIXED_DUMP_FILE = '修复后标书正文.txt';
export const FIXED_CHECK_FILE = '修复后检查结果.json';
export const RECHECK_FILE = '复查结果.json';
export const REVIEW_FILE = '复核结论.json';
export const PRESET_FILE = '格式要求.json';
export const TENDER_FILE = '招标文件.md';
export const MAX_EDITS_PER_CALL = 30;
const AGENT_TIMEOUT_MS = 12 * 60 * 1000;

export interface FixAgentDump {
  text: string;
  images?: BlindCheckDumpImage[];
}

export interface FixAgentInput {
  projectWorkspaceDir: string;
  sourceRel: string;
  outputRel: string;
  profile: BlindCheckProfile;
  preset: BlindCheckPreset;
  sensitiveWords: Array<{ text: string; source: string }>;
  headingFallback: boolean;
  imageFacts: Array<{ part: string; color: boolean; color_ratio: number }>;
  checkGroups: BlindCheckFindingGroup[];
  review: BlindCheckReview;
  afterGroups: BlindCheckFindingGroup[];
  fixRules: string[];
  fixableRules: Set<string>;
  fixedDump: FixAgentDump;
  /** 修复副本 docx 的绝对路径，供 inspect-image 读取图片画面。 */
  fixedDocxPath?: string;
  inspectImageChat?: (request: BlindCheckImageChatRequest) => Promise<string>;
  reviewImages?: BlindCheckDumpImage[];
  tenderText?: string;
  openXml: Pick<OpenXmlHelperService, 'blindCheckEdit' | 'blindCheckInspect'>;
  agentService?: AgentService;
  signal?: AbortSignal;
  onActivity?: (message: string) => void;
}

export interface FixAgentResult {
  skipped: boolean;
  reason?: string;
  error?: string;
  disposition?: BlindCheckDisposition;
  edits: BlindCheckFixEdit[];
  finalReport?: MappedBlindCheckReport;
  finalDump?: FixAgentDump;
}

interface EditParam {
  issue: string;
  op: 'replace' | 'delete_paragraph' | 'clear_image_alt';
  target: string;
  find?: string;
  replace?: string;
}

function toolResult(payload: unknown) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function buildFixPrompt(input: { hasTender: boolean; canInspectImages?: boolean }): string {
  return `程序已按用户勾选的修复项完成自动修复，修复副本就是现在要修改的文档。请接着处理剩下的问题：能用文字级修改解决的直接修改，不能修改的写明原因和人工处理方法。

本阶段的材料（当前工作目录）：
- ${OPEN_ITEMS_FILE}：需要你处理的问题，id 与检查阶段一致（g 为程序问题，a 为复核补充问题）。程序问题的 locations 是修复副本里的位置；候选问题附带复核阶段的判定（verdicts），判为 not_problem 的不用处理。
- ${FIXED_DUMP_FILE}：修复副本的逐段文本。段落编号与检查阶段可能不同（程序拆段、删空段后会变化），请按原文检索定位；行内〔〕里是标注，不是原文。locations 里 unverified 为 true 的是检查时核对不上的摘录，修改前先检索确认原文。
- ${FIXED_CHECK_FILE}：程序对修复副本的复查结果。
- ${REVIEW_FILE}：检查阶段的 AI 复核结论（summary、clauses、issues、verdicts）。
- ${PRESET_FILE}：程序检查与修复使用的格式预设。
${input.hasTender ? `- ${TENDER_FILE}：招标文件正文，可用于确认条款和修改要求。` : '- 本次没有招标文件正文，修改要求以复核结论和格式预设为准。'}

可用工具：
- apply-edits：提交一批文字级修改（每批最多 ${MAX_EDITS_PER_CALL} 条），由程序在修复副本上执行，每条都写明对应的问题编号 issue。只支持三种修改：
  - replace：替换段落里的一处文字。find 必须逐字取自 ${FIXED_DUMP_FILE} 该段，并在段内只出现一次；replace 是替换后的文字，可为空（表示删去这几个字）。
  - delete_paragraph：删除整段，find 填该段完整原文。带分节符或分页符的段落、标题、目录、单元格里唯一的段落不能删。
  - clear_image_alt：清除图片的替代文字和标题，target 为图片编号，不需要 find。
  同一批修改都按提交时的段落编号定位。修改后程序会校验文档结构，并更新 ${FIXED_DUMP_FILE}；删段后编号会变，后续修改以更新后的文件为准。
- recheck：用同一份格式预设重新检查修复副本，写出 ${RECHECK_FILE}，并列出修改后新出现的问题。
- 通用 read/write/bash 只能用于读取材料或写结果文件，不能直接修改修复副本里的 Word 文档；修改文档必须使用 apply-edits。
${input.canInspectImages
    ? '- inspect-image：需要确认图片画面里的文字、徽标、印章或是否彩色时使用，参数 image 为图片编号（img 编号）。图片画面里的内容无法用 apply-edits 文字级修改，确认后请留给人工并在处理结果中说明。'
    : '- 本次无法查看图片画面（没有 inspect-image）。图片替代文字可以用 clear_image_alt 清除；图片画面里的文字、徽标或印章无法文字级修改，请留给人工并在处理结果中说明。不要修改其他材料文件，不要调用 ask-user。'}

修改原则：
- 只改有问题的字词：删除或替换可识别身份的名称和以往工程名称，把写错的工程名称改为本次招标的工程名称或“本工程”，删除不应出现的整段文字，清除带身份信息的图片替代文字。
- 不改格式（格式由程序修复），不重写整段内容，不新增段落，不拆分文档。
- 以下情况不修改，留给人工：按评审模块拆分文件或重编页码，整段或整章内容与招标项目不符需要重写，图片画面里的文字或徽标，需要投标人确认的事实（人员、工期、数量等）。
- 修改后调用 recheck，确认没有新出现的问题；有就修正。

最后把每个待处理问题的处理结论写入 ${DISPOSITION_OUTPUT_FILE}，并调用 json-validation 校验，只传 {"file_path":"${DISPOSITION_OUTPUT_FILE}"}：
{
  "summary": "一两句话总结本次处理",
  "items": [{ "id": "a1", "action": "fixed|manual", "reason": "manual 时写为什么不能自动修改", "suggestion": "manual 时写人工具体怎么改（位置和做法）" }],
  "clauses": [{ "id": "c1", "status": "pass|fail|unknown", "explanation": "修复后的判断" }]
}
- items 必须包含 ${OPEN_ITEMS_FILE} 里的每个编号，每个只写一次。fixed 表示已通过 apply-edits 改好，reason 和 suggestion 可留空。
- clauses 只写修复后状态有变化的条款，没有变化可以是空数组；条款编号必须来自 ${REVIEW_FILE}。
- 程序会用复查结果核对处理情况，没有真正改掉的问题会显示为待人工处理。
- 全部完成后，用不超过 100 字说明本次处理结果。`;
}

export async function runBlindCheckFixAgent(input: FixAgentInput): Promise<FixAgentResult> {
  const agentService = input.agentService;
  if (!agentService?.runTask) throw new Error('AI Agent 服务未初始化，无法运行 AI 修复');
  const openItems = buildOpenItems({
    checkGroups: input.checkGroups,
    review: input.review,
    afterGroups: input.afterGroups,
    fixRules: input.fixRules,
    fixableRules: input.fixableRules,
  });
  if (!openItems.length) {
    return { skipped: true, reason: '程序修复后没有需要 AI 处理的问题', edits: [] };
  }

  const edits: BlindCheckFixEdit[] = [];
  let dump: FixAgentDump = {
    text: String(input.fixedDump?.text || ''),
    images: input.fixedDump?.images || [],
  };
  let lastFinalReport: MappedBlindCheckReport | null = null;

  const materials: AgentRunTaskPayload['files'] = [
    { path: OPEN_ITEMS_FILE, content: JSON.stringify(openItems, null, 2) },
    { path: FIXED_DUMP_FILE, content: dump.text },
    { path: FIXED_CHECK_FILE, content: JSON.stringify(groupsForAgent(input.afterGroups), null, 2) },
    {
      path: REVIEW_FILE,
      content: JSON.stringify({
        summary: input.review.summary,
        clauses: input.review.clauses,
        issues: input.review.issues,
        verdicts: input.review.verdicts,
        hasTender: input.review.hasTender,
        tenderName: input.review.tenderName,
      }, null, 2),
    },
    { path: PRESET_FILE, content: JSON.stringify(presetForAgent(input.preset), null, 2) },
  ];
  if (input.tenderText) materials.push({ path: TENDER_FILE, content: input.tenderText });

  const inspectFixed = async (): Promise<MappedBlindCheckReport> => mapReport((await input.openXml.blindCheckInspect(input.projectWorkspaceDir, {
    source: input.outputRel,
    profile: input.profile,
    sensitive_words: input.sensitiveWords,
    image_facts: input.imageFacts,
    heading_fallback: input.headingFallback,
  }, { signal: input.signal })).report);

  const canInspectImages = Boolean(input.inspectImageChat && input.fixedDocxPath && (dump.images || []).length);
  const create_tools: AgentRunTaskPayload['create_tools'] = ({ Type, workspaceDir }) => [
    ...(canInspectImages ? [createInspectImageTool({
      Type,
      workspaceDir,
      docxPath: () => input.fixedDocxPath as string,
      images: () => dump.images || [],
      chat: input.inspectImageChat as (request: BlindCheckImageChatRequest) => Promise<string>,
    })] : []),
    {
      name: 'apply-edits',
      label: '修改修复副本',
      description: `在修复副本上执行一批文字级修改（最多 ${MAX_EDITS_PER_CALL} 条）：replace 替换段内一处文字，delete_paragraph 删除整段，clear_image_alt 清除图片替代文字。返回每条修改的执行结果，并更新 ${FIXED_DUMP_FILE}。`,
      executionMode: 'sequential',
      parameters: Type.Object({
        edits: Type.Array(Type.Object({
          issue: Type.String({ minLength: 1, description: '对应的问题编号（g 或 a 编号）' }),
          op: Type.Union([Type.Literal('replace'), Type.Literal('delete_paragraph'), Type.Literal('clear_image_alt')]),
          target: Type.String({ minLength: 1, description: '段落编号或图片编号' }),
          find: Type.Optional(Type.String({ description: 'replace 时为段内要替换的原文；delete_paragraph 时为该段完整原文' })),
          replace: Type.Optional(Type.String({ description: 'replace 时替换后的文字，可为空' })),
        }, { additionalProperties: false }), { minItems: 1, maxItems: MAX_EDITS_PER_CALL }),
      }, { additionalProperties: false }),
      async execute(_toolCallId: string, rawParams: unknown) {
        const params = rawParams as { edits: EditParam[] };
        const mapped = params.edits.map((edit) => ({
          op: edit.op,
          target: edit.target,
          find: edit.find || '',
          replace: edit.replace || '',
        }));
        const { report } = await input.openXml.blindCheckEdit(input.projectWorkspaceDir, {
          source: input.outputRel,
          original: input.sourceRel,
          profile: input.profile,
          sensitive_words: input.sensitiveWords,
          image_facts: [],
          heading_fallback: input.headingFallback,
          edits: mapped,
        }, { signal: input.signal });
        const outcomeList = Array.isArray(report.results) ? report.results as Array<Record<string, unknown>> : [];
        for (const outcome of outcomeList) {
          if (!outcome.ok) continue;
          const edit = params.edits[Number(outcome.index)];
          if (!edit) continue;
          edits.push({
            issue: edit.issue,
            op: edit.op,
            target: edit.target,
            before: String(outcome.before || ''),
            after: String(outcome.after || ''),
          });
        }
        const nextDump = report.dump as { text?: unknown; images?: BlindCheckDumpImage[] } | undefined;
        if (nextDump && typeof nextDump.text === 'string') {
          dump = { text: nextDump.text, images: Array.isArray(nextDump.images) ? nextDump.images : [] };
          await fs.writeFile(path.join(workspaceDir, FIXED_DUMP_FILE), dump.text, 'utf8');
        }
        const applied = Number(report.applied || 0);
        return toolResult({
          applied,
          results: outcomeList.map((item) => ({
            index: item.index,
            issue: params.edits[Number(item.index)]?.issue,
            ok: item.ok,
            message: item.message,
            before: item.before,
            after: item.after,
          })),
          structureValidation: report.validation ?? null,
          note: applied ? `${FIXED_DUMP_FILE} 已更新，删段后段落编号会变化，后续修改以新文件为准` : '本批没有生效的修改',
        });
      },
    },
    {
      name: 'recheck',
      label: '复查修复副本',
      description: `用同一份格式预设重新检查修复副本，结果写入 ${RECHECK_FILE}，返回各风险数量和修改后新出现的问题。`,
      executionMode: 'sequential',
      parameters: Type.Object({}, { additionalProperties: false }),
      async execute(_toolCallId: string) {
        const report = await inspectFixed();
        await fs.writeFile(path.join(workspaceDir, RECHECK_FILE), JSON.stringify(groupsForAgent(report.groups), null, 2), 'utf8');
        const added = newProblemGroups(input.afterGroups, report.groups);
        return toolResult({
          summary: report.summary,
          newProblems: added.map((group) => ({
            message: group.message,
            count: group.count,
            samples: group.samples.map((sample) => `${sample.where}：${sample.text}`),
          })),
          note: added.length ? '以上是修改后新出现的问题，请修正' : '没有新出现的问题',
        });
      },
    },
  ];

  let result;
  try {
    const taskResult = await agentService.runTask({
      title: '暗标 AI 修复',
      prompt: buildFixPrompt({ hasTender: Boolean(input.tenderText), canInspectImages }),
      files: materials,
      output_file: DISPOSITION_OUTPUT_FILE,
      timeout_ms: AGENT_TIMEOUT_MS,
      max_retries: 1,
      signal: input.signal,
      json_validation_schemas: { [DISPOSITION_OUTPUT_FILE]: DISPOSITION_SCHEMA as unknown as object },
      create_tools,
      validateOutput: async (candidate) => {
        const checked = validateDispositionOutput(candidate.output_content || '', {
          openItems,
          clauses: input.review.clauses,
        });
        if (!checked.value) {
          throw new Error(checked.issues.map((issue) => issue.message).slice(0, 8).join('\n') || '处理结果未通过校验');
        }
        lastFinalReport = await inspectFixed();
        const added = newProblemGroups(input.afterGroups, lastFinalReport.groups);
        if (added.length) {
          throw new Error(added.map((group) => `修改后新出现：${group.message}（${group.count} 处，如 ${group.samples.map((sample) => sample.where).slice(0, 3).join('、')}），请修正对应修改`).join('\n'));
        }
        return checked;
      },
      onActivity: (event) => {
        if (event.visible === false || !event.message) return;
        input.onActivity?.(event.message);
      },
    });
    if (!taskResult.success) {
      result = {
        skipped: false,
        error: taskResult.status === 'busy' ? 'AI Agent 正在处理其他任务，请稍后重试' : 'AI 修复任务未成功完成',
        edits,
      } satisfies FixAgentResult;
    } else {
      const validation = taskResult.validation_result as { value?: BlindCheckDisposition } | null;
      let disposition = validation?.value || null;
      if (!disposition) {
        const checked = validateDispositionOutput(taskResult.output_content || '', { openItems, clauses: input.review.clauses });
        if (!checked.value) throw new Error(checked.issues.map((issue) => issue.message).slice(0, 8).join('；') || 'AI 修复处理结果未通过校验');
        disposition = checked.value;
      }
      const finalReport = lastFinalReport || await inspectFixed();
      result = {
        skipped: false,
        disposition,
        edits,
        finalReport,
        finalDump: dump,
      } satisfies FixAgentResult;
    }
  } catch (error) {
    result = {
      skipped: false,
      error: errorMessage(error, 'AI 修复失败'),
      edits,
    } satisfies FixAgentResult;
  }
  return result;
}
