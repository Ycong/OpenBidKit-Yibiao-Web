// 自动判定招标文件是单标段还是多标段（桌面 bidSectionModeDetection.cjs 的 Web 等价实现）。
//
// 判定顺序（桌面 2026-11-24 语义 + Web 必须保留的确定性兜底）：
//  1. 配置了 Jev API Key 时，按 20 万字符切分原文逐段调用 Jev（TypeSafe Noul 二分类），
//     任一段概率 >= 0.5 即多标段；失败/返回非法的段落交给下一步。
//  2. 普通文本模型对剩余文本按上下文长度切分，逐段询问 has_multiple 布尔值。
//  3. 以上 AI 都不可用、返回非法或全部失败时，回退到本地确定性正则 detectBidSections，
//     保证 AI 故障不会让导入/识别流程整体失败。
//
// 对齐点：sectionQuestion 文案、Jev 200000 字符分段（不重叠、不截断代理对）、
// 文本模型 validator 只接受布尔判断；差异：桌面任一文本段失败会抛错，Web 记录告警并
// 对该段落使用确定性正则兜底（不抛错）。
import { splitUserTextByContextLimit } from '../document/userTextSplitter';
import { DEFAULT_JEV_BASE_URL, DEFAULT_JEV_MODEL_NAME } from '../config/normalize';
import { detectBidSections, type BidSectionDetection } from './bidSectionDetector';

export const JEV_SEGMENT_LIMIT = 200000;

export const sectionQuestion = {
  instructions: '本次招标项目是否实际划分为两个或以上独立的投标范围？',
  criteria: {
    true: '原文明确划分出至少两个可分别投标或分别评审、授标的标段、标包、采购包、包件或标的。',
    false: '本次只有一个或未划分独立投标范围。章节、采购明细、同一标段的重复提及，以及仅在通用条款或模板中提到多个标段，均不算实际划分。',
  },
};

export type BidSectionMode = 'single' | 'multiple';
export type BidSectionModeSource = 'jev' | 'ai' | 'jev+ai' | 'regex';

export interface BidSectionModeAiService {
  getConfig?: () => Record<string, unknown>;
  requestJevNoul?: (request: Record<string, unknown>) => Promise<unknown>;
  requestJson?: (request: Record<string, unknown>) => Promise<unknown>;
}

export interface BidSectionModeResult {
  mode: BidSectionMode;
  source: BidSectionModeSource;
  /** 本地确定性正则结果，无论 AI 是否可用都会计算，便于页面/日志展示与排障。 */
  deterministic: BidSectionDetection;
  warnings: string[];
}

/** 按字符切分 Jev 输入，不重叠也不截断多字节字符（对应桌面 splitJevSegments）。 */
export function splitJevSegments(markdown: string, limit: number = JEV_SEGMENT_LIMIT): string[] {
  const text = String(markdown || '');
  const segmentLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : JEV_SEGMENT_LIMIT;
  if (text.length <= segmentLimit) return [text];
  const segments: string[] = [];
  let start = 0;
  let offset = 0;
  let count = 0;
  for (const character of text) {
    offset += character.length;
    if (++count === segmentLimit) {
      segments.push(text.slice(start, offset));
      start = offset;
      count = 0;
    }
  }
  if (start < offset) segments.push(text.slice(start));
  return segments;
}

/** Jev 概率规范化：只接受 [0,1] 内的有限数字，否则返回 null（调用方回退）。 */
export function normalizeJevProbability(value: unknown): number | null {
  const probability = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) return null;
  return probability;
}

/**
 * 文本模型 has_multiple 结果规范化：接受布尔值，或字符串 "true"/"false"；
 * 其余（缺失、数字、其他字符串）一律视为非法并抛错，由调用方回退确定性识别。
 */
export function normalizeSectionModeAnswer(value: unknown): boolean {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>).has_multiple
    : value;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error('has_multiple 必须是布尔值');
}

/** 读取 Jev 连接配置：优先显式配置，其次环境变量；模型/地址使用桌面默认值。 */
export function resolveJevConfig(config: Record<string, unknown> | undefined | null): {
  baseUrl: string;
  modelName: string;
  apiKey: string;
} {
  const source = (config || {}) as Record<string, unknown>;
  const pick = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const env = (key: string) => pick((process.env as Record<string, string | undefined>)[key]);
  return {
    baseUrl: pick(source.jev_base_url) || env('JEV_API_URL') || DEFAULT_JEV_BASE_URL,
    modelName: pick(source.jev_model_name) || env('JEV_MODEL_NAME') || DEFAULT_JEV_MODEL_NAME,
    apiKey: pick(source.jev_api_key) || env('JEV_API_KEY'),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildModeSystemPrompt(): string {
  return `${sectionQuestion.instructions}\n是：${sectionQuestion.criteria.true}\n否：${sectionQuestion.criteria.false}\n只返回 JSON 对象，字段 has_multiple 必须为布尔值，JSON 格式：{"has_multiple":false}。`;
}

/**
 * 自动判定单/多标段。AI（Jev / 普通文本模型）不可用或返回非法时回退确定性正则，
 * 不因 AI 故障抛出异常；只有外部 signal 已取消时才会抛错。
 */
export async function detectBidSectionMode(
  markdown: string,
  aiService: BidSectionModeAiService,
  signal?: AbortSignal,
): Promise<BidSectionModeResult> {
  const text = String(markdown || '');
  const deterministic = detectBidSections(text);
  const warnings: string[] = [];
  const regexMode: BidSectionMode = deterministic.hasMultiple ? 'multiple' : 'single';

  if (!text.trim()) {
    return { mode: 'single', source: 'regex', deterministic, warnings };
  }

  const config = typeof aiService?.getConfig === 'function' ? (aiService.getConfig() || {}) : {};
  const jev = resolveJevConfig(config);
  let textInputs: string[] = [text];
  let jevAttempted = false;

  if (jev.apiKey && typeof aiService?.requestJevNoul === 'function') {
    jevAttempted = true;
    const segments = splitJevSegments(text);
    const results = await Promise.allSettled(
      segments.map((state) => aiService.requestJevNoul!({
        baseUrl: jev.baseUrl,
        modelName: jev.modelName,
        apiKey: jev.apiKey,
        state,
        question: sectionQuestion,
        signal,
      })),
    );
    signal?.throwIfAborted();

    let multiple = false;
    const failedSegments: string[] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const probability = normalizeJevProbability(result.value);
        if (probability === null) {
          warnings.push(`Jev 第 ${index + 1}/${segments.length} 段未返回有效概率，已改由普通文本模型识别。`);
          failedSegments.push(segments[index]);
        } else if (probability >= 0.5) {
          multiple = true;
        }
        return;
      }
      warnings.push(`Jev 第 ${index + 1}/${segments.length} 段请求失败：${errorMessage(result.reason)}，已改由普通文本模型识别。`);
      failedSegments.push(segments[index]);
    });

    if (multiple) {
      return { mode: 'multiple', source: 'jev', deterministic, warnings };
    }
    if (!failedSegments.length) {
      return { mode: 'single', source: 'jev', deterministic, warnings };
    }
    textInputs = failedSegments;
  }

  let textAiAttempted = false;
  if (typeof aiService?.requestJson === 'function') {
    const texts = textInputs.flatMap((input) => splitUserTextByContextLimit(input, config));
    if (texts.length) {
      textAiAttempted = true;
      const results = await Promise.allSettled(
        texts.map((content) => aiService.requestJson!({
          messages: [
            { role: 'system', content: buildModeSystemPrompt() },
            { role: 'user', content },
          ],
          signal,
          logTitle: '自动识别标段',
          progressLabel: '自动识别标段',
          validator(result: unknown) {
            normalizeSectionModeAnswer(result);
          },
        })),
      );
      signal?.throwIfAborted();

      let multiple = false;
      const failedTexts: string[] = [];
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') {
          warnings.push(`标段文本模型第 ${index + 1}/${texts.length} 段请求失败：${errorMessage(result.reason)}`);
          failedTexts.push(texts[index]);
          return;
        }
        try {
          if (normalizeSectionModeAnswer(result.value)) multiple = true;
        } catch (error) {
          warnings.push(`标段文本模型第 ${index + 1}/${texts.length} 段返回非法：${errorMessage(error)}`);
          failedTexts.push(texts[index]);
        }
      });

      if (multiple) {
        return { mode: 'multiple', source: jevAttempted ? 'jev+ai' : 'ai', deterministic, warnings };
      }
      if (!failedTexts.length) {
        return { mode: 'single', source: jevAttempted ? 'jev+ai' : 'ai', deterministic, warnings };
      }

      // 只有 AI 失败/非法的段落才使用确定性兜底（已成功的段落以模型判断为准）。
      const failedDeterministic = detectBidSections(failedTexts.join('\n'));
      const anyValidAiResult = results.some((result) => result.status === 'fulfilled')
        && failedTexts.length < texts.length;
      if (failedDeterministic.hasMultiple) {
        warnings.push('标段 AI 识别存在失败段落，已回退本地确定性规则兜底。');
        return { mode: 'multiple', source: 'regex', deterministic, warnings };
      }
      if (anyValidAiResult) {
        return { mode: 'single', source: jevAttempted ? 'jev+ai' : 'ai', deterministic, warnings };
      }
      warnings.push('标段 AI 识别不可用，已回退本地确定性规则。');
      return { mode: regexMode, source: 'regex', deterministic, warnings };
    }
  }

  warnings.push(jevAttempted
    ? 'Jev 与普通文本模型均不可用，已回退本地确定性规则。'
    : '未配置可用的标段识别 AI，已回退本地确定性规则。');
  return { mode: regexMode, source: 'regex', deterministic, warnings };
}
