// 自动识别当前投标范围招标原文是否包含暗标编制/评审要求。
// 对应桌面 bidDarkModeDetection.cjs：配置 Jev 时先按 20 万字符分段调用 Jev Noul，
// 失败/非法段交给普通文本模型按上下文切分识别 is_dark_bid；任一为 true 即暗标。
import { splitUserTextByContextLimit } from '../document/userTextSplitter';
import {
  normalizeJevProbability,
  resolveJevConfig,
  splitJevSegments,
} from './bidSectionModeDetection';

const darkBidQuestion = {
  instructions: '本次招标文件对投标文件（技术标或整本响应文件）是否明确提出了“暗标”编制或暗标评审要求？',
  criteria: {
    true: '原文明确规定投标文件（或其技术部分/施工组织设计/技术方案）采用“暗标”方式编制或评审，或明确规定不得出现投标人名称、徽标、暗号、特定版式/色彩标记否则按废标/扣分处理的暗标匿名条款。',
    false: '原文未要求采用暗标编制或评审，正常要求署名盖章，或仅在通用电子招投标系统术语中提及“暗标”但本项目适用“明标”。',
  },
};

export interface DarkBidAiService {
  getConfig: () => Record<string, unknown>;
  requestJevNoul?: (request: Record<string, unknown>) => Promise<unknown>;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
}

export async function detectBidDarkMode(
  markdown: string,
  aiService: DarkBidAiService,
  signal?: AbortSignal,
): Promise<'dark' | 'bright'> {
  const config = typeof aiService.getConfig === 'function' ? aiService.getConfig() : {};
  const text = String(markdown || '');
  const jev = resolveJevConfig(config);
  let inputs = [text];
  if (jev.apiKey && typeof aiService.requestJevNoul === 'function') {
    const segments = splitJevSegments(text);
    const results = await Promise.allSettled(
      segments.map((state) => aiService.requestJevNoul!({
        baseUrl: jev.baseUrl,
        modelName: jev.modelName,
        apiKey: jev.apiKey,
        state,
        question: darkBidQuestion,
        signal,
      })),
    );
    signal?.throwIfAborted();
    let dark = false;
    const failedSegments: string[] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const probability = normalizeJevProbability(result.value);
        if (probability === null) failedSegments.push(segments[index]);
        else if (probability >= 0.5) dark = true;
      } else {
        failedSegments.push(segments[index]);
      }
    });
    if (dark) return 'dark';
    inputs = failedSegments;
    if (!inputs.length) return 'bright';
  }

  const textInputs = inputs.flatMap((input) => splitUserTextByContextLimit(input, config));
  const results = await Promise.allSettled(textInputs.map((text) => aiService.requestJson({
    messages: [
      {
        role: 'system',
        content: `${darkBidQuestion.instructions}\n是：${darkBidQuestion.criteria.true}\n否：${darkBidQuestion.criteria.false}\n只返回 JSON 对象，字段 is_dark_bid 必须为布尔值，JSON 格式：{"is_dark_bid":false}。`,
      },
      { role: 'user', content: text },
    ],
    signal,
    logTitle: '自动识别暗标',
    progressLabel: '自动识别暗标',
    validator(result: any) {
      if (typeof result?.is_dark_bid !== 'boolean') {
        throw new Error('is_dark_bid 必须是布尔值');
      }
    },
  })));
  signal?.throwIfAborted();
  if (results.some((result) => result.status === 'fulfilled' && (result.value as { is_dark_bid?: boolean })?.is_dark_bid === true)) {
    return 'dark';
  }
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  return 'bright';
}
