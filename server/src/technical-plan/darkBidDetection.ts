// 自动识别当前投标范围招标原文是否包含暗标编制/评审要求。
// 对应桌面 bidDarkModeDetection.cjs：按上下文切分文本，调用文本模型输出 is_dark_bid；任一为 true 即暗标。
import { splitUserTextByContextLimit } from '../document/userTextSplitter';

const darkBidQuestion = {
  instructions: '本次招标文件对投标文件（技术标或整本响应文件）是否明确提出了“暗标”编制或暗标评审要求？',
  criteria: {
    true: '原文明确规定投标文件（或其技术部分/施工组织设计/技术方案）采用“暗标”方式编制或评审，或明确规定不得出现投标人名称、徽标、暗号、特定版式/色彩标记否则按废标/扣分处理的暗标匿名条款。',
    false: '原文未要求采用暗标编制或评审，正常要求署名盖章，或仅在通用电子招投标系统术语中提及“暗标”但本项目适用“明标”。',
  },
};

export interface DarkBidAiService {
  getConfig: () => Record<string, unknown>;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
}

export async function detectBidDarkMode(
  markdown: string,
  aiService: DarkBidAiService,
  signal?: AbortSignal,
): Promise<'dark' | 'bright'> {
  const config = typeof aiService.getConfig === 'function' ? aiService.getConfig() : {};
  const textInputs = splitUserTextByContextLimit(String(markdown || ''), config);
  const results = await Promise.allSettled(textInputs.map((text) => aiService.requestJson({
    messages: [
      {
        role: 'system',
        content: `${darkBidQuestion.instructions}\n是：${darkBidQuestion.criteria.true}\n否：${darkBidQuestion.criteria.false}\n只返回 JSON 对象，字段 is_dark_bid 必须为布尔值。`,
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
