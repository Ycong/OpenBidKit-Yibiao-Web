// 提示词前缀缓存（移植自桌面 client/electron/utils/promptPrefixCache.cjs）。
//
// 桌面版通过「先发一条只含公共前缀、只允许 1 个输出 token 的短请求」写入供应商前缀缓存，
// 稍等供应商落缓存后再并发发起正式请求。Web 服务端 AI 代理与桌面走同一套 OpenAI 兼容协议，
// 因此保留同样口径的预热：
//   - 公共材料单独作为一条 user 消息（模型服务只在消息边界复用前缀）；
//   - 预热与正式请求共用 sharedPrefixMessages()，保证该消息逐字相同；
//   - 预热失败不影响正式请求（安全降级），只记录统计并继续；
//   - 支持多模态 content 数组（JSON 序列化后比较）与 response_format 对齐缓存键。
//
// 供应商不返回 cached_tokens（或服务端代理不支持某家供应商的缓存机制）时，
// 由 ai/service.ts 在每次文本响应后记录 usage；无缓存字段时 cached_tokens=0，
// 统计仍可用（warmup 成功次数 / 请求数），行为与未接入缓存一致，不会报错。
import { setTimeout as delay } from 'node:timers/promises';

/** 预热后等待供应商异步落缓存的稳定时间（与桌面一致）。 */
export const PREFIX_WARMUP_SETTLE_MS = 1500;

export interface PromptMessage {
  role: string;
  content: unknown;
  [key: string]: unknown;
}

export interface PromptPrefixCacheAiService {
  chat: (request: Record<string, unknown>) => Promise<string>;
  getConfig?: () => Record<string, unknown>;
}

/**
 * 公共材料单独作为一条 user 消息：模型服务只在消息边界复用前缀缓存，
 * 同一条消息内的相同前缀不会命中；预热与正式请求共用本函数，保证消息逐字相同。
 * 没有公共材料时只有 system 和本项内容。
 */
export function sharedPrefixMessages(
  system: string,
  sharedInput?: string | null,
  itemInput?: string | null,
): PromptMessage[] {
  return [
    { role: 'system', content: system },
    ...(sharedInput ? [{ role: 'user', content: sharedInput }] : []),
    ...(itemInput ? [{ role: 'user', content: itemInput }] : []),
  ];
}

/**
 * 计算多组消息的最长公共前缀（逐条比较 role 与 content）。
 * 供 Web 既有「先生成第一节再并发其余小节」的调度在并发前预热公共前缀：
 * 各小节消息只在尾部不同，取公共前缀单独预热即可提升缓存命中率。
 */
export function commonMessagePrefix(messageLists: PromptMessage[][]): PromptMessage[] {
  const lists = (messageLists || []).filter((list) => Array.isArray(list) && list.length > 0);
  if (!lists.length) return [];
  const first = lists[0];
  let prefixLength = first.length;
  for (let listIndex = 1; listIndex < lists.length; listIndex += 1) {
    const list = lists[listIndex];
    let i = 0;
    while (i < prefixLength && i < list.length && sameMessage(first[i], list[i])) i += 1;
    prefixLength = i;
    if (prefixLength === 0) break;
  }
  // 至少留下一条 system 消息；若连 role 都不一致则不预热。
  return first.slice(0, prefixLength).map((message) => ({ ...message }));
}

function sameMessage(a: PromptMessage | undefined, b: PromptMessage | undefined): boolean {
  if (!a || !b) return false;
  if (String(a.role || '') !== String(b.role || '')) return false;
  const aContent = a.content;
  const bContent = b.content;
  if (typeof aContent === 'string' || typeof bContent === 'string') {
    return String(aContent ?? '') === String(bContent ?? '');
  }
  // 多模态 content 数组（text/image_url 混合）：按稳定 JSON 比较。
  try {
    return JSON.stringify(aContent) === JSON.stringify(bContent);
  } catch {
    return false;
  }
}

/**
 * 预热公共前缀缓存。
 * 未传 signal 时由调用方的队列作用域负责取消；JSON 模式请求须透传 responseFormat 对齐缓存键。
 * 任何失败仅通知 onActivity 并继续（不阻断正式请求）。
 */
export async function warmPromptPrefix(options: {
  aiService: PromptPrefixCacheAiService;
  messages: PromptMessage[];
  responseFormat?: unknown;
  signal?: AbortSignal;
  onActivity?: (event: { message: string }) => void;
  logTitle?: string;
  label: string;
  settleMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  const { aiService, messages, responseFormat, signal, onActivity, logTitle, label } = options;
  if (!Array.isArray(messages) || messages.length === 0) return { ok: false, skipped: true };
  if (signal?.aborted) return { ok: false, skipped: true, error: 'aborted' };
  const settleMs = typeof options.settleMs === 'number' ? options.settleMs : PREFIX_WARMUP_SETTLE_MS;
  const sleep = options.sleep || ((ms: number, abortSignal?: AbortSignal) => delay(ms, undefined, abortSignal ? { signal: abortSignal } : undefined));
  const config = aiService.getConfig?.() || {};
  const provider = String(config.text_model_provider || config.textModelProvider || '') || undefined;
  const model = String(config.model_name || config.modelName || '') || undefined;
  onActivity?.({ message: `正在预热${label}缓存` });
  try {
    await aiService.chat({
      signal,
      logTitle,
      output_token_limit: 1,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    });
    recordPromptCacheWarmup({ ok: true, label, model, provider });
    // 部分服务在请求结束后才异步构建前缀缓存，稍候再放开后续请求。
    if (settleMs > 0) await sleep(settleMs, signal);
    return { ok: true };
  } catch (error) {
    signal?.throwIfAborted?.();
    const message = error instanceof Error ? error.message : String(error);
    recordPromptCacheWarmup({ ok: false, label, error: message, model, provider });
    onActivity?.({ message: `${label}缓存预热失败，直接继续：${message}` });
    return { ok: false, error: message };
  }
}

// ---- 缓存命中统计（进程级，安全降级：不依赖供应商返回缓存字段） ----

export interface PromptPrefixCacheStats {
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  /** cachedTokens / inputTokens；无输入 token 时为 null。 */
  hitRate: number | null;
  warmupRequests: number;
  warmupSuccesses: number;
  warmupFailures: number;
  warmupInputTokens: number;
  warmupCachedTokens: number;
  lastUpdatedAt: string | null;
  byProvider: Record<string, {
    requests: number;
    inputTokens: number;
    cachedTokens: number;
    warmupRequests: number;
    warmupSuccesses: number;
    warmupFailures: number;
  }>;
}

const EMPTY_BY_PROVIDER: PromptPrefixCacheStats['byProvider'][string] = {
  requests: 0, inputTokens: 0, cachedTokens: 0, warmupRequests: 0, warmupSuccesses: 0, warmupFailures: 0,
};

const stats: PromptPrefixCacheStats = {
  requests: 0,
  inputTokens: 0,
  cachedTokens: 0,
  hitRate: null,
  warmupRequests: 0,
  warmupSuccesses: 0,
  warmupFailures: 0,
  warmupInputTokens: 0,
  warmupCachedTokens: 0,
  lastUpdatedAt: null,
  byProvider: {},
};

function providerBucket(provider: string) {
  const key = provider || 'unknown';
  if (!stats.byProvider[key]) stats.byProvider[key] = { ...EMPTY_BY_PROVIDER };
  return stats.byProvider[key];
}

function refreshHitRate(): void {
  stats.hitRate = stats.inputTokens > 0 ? Number((stats.cachedTokens / stats.inputTokens).toFixed(4)) : null;
  stats.lastUpdatedAt = new Date().toISOString();
}

/**
 * 每次文本响应完成后调用：usage 使用 ai/service.ts 归一化后的
 * { prompt_tokens, completion_tokens, total_tokens, cached_tokens }。
 * 供应商无缓存字段时 cached_tokens 为 0，不影响统计口径。
 */
export function recordPromptCacheUsage(options: {
  provider?: string;
  model?: string;
  usage?: { prompt_tokens?: number; cached_tokens?: number } | null;
  warmup?: boolean;
}): void {
  const promptTokens = Math.max(0, Math.floor(Number(options.usage?.prompt_tokens || 0)));
  const cachedTokens = Math.max(0, Math.floor(Number(options.usage?.cached_tokens || 0)));
  const bucket = providerBucket(String(options.provider || 'unknown'));
  if (options.warmup) {
    stats.warmupRequests += 1;
    stats.warmupInputTokens += promptTokens;
    stats.warmupCachedTokens += cachedTokens;
    bucket.warmupRequests += 1;
  } else {
    stats.requests += 1;
    stats.inputTokens += promptTokens;
    stats.cachedTokens += cachedTokens;
    bucket.requests += 1;
    bucket.inputTokens += promptTokens;
    bucket.cachedTokens += cachedTokens;
  }
  refreshHitRate();
}

export function recordPromptCacheWarmup(options: {
  ok: boolean;
  label?: string;
  error?: string;
  provider?: string;
  model?: string;
}): void {
  const bucket = providerBucket(String(options.provider || 'unknown'));
  if (options.ok) {
    stats.warmupSuccesses += 1;
    bucket.warmupSuccesses += 1;
  } else {
    stats.warmupFailures += 1;
    bucket.warmupFailures += 1;
  }
  refreshHitRate();
}

export function getPromptPrefixCacheStats(): PromptPrefixCacheStats {
  return { ...stats, byProvider: Object.fromEntries(Object.entries(stats.byProvider).map(([key, value]) => [key, { ...value }])) };
}

/** 仅测试使用：重置进程级统计。 */
export function resetPromptPrefixCacheStatsForTest(): void {
  stats.requests = 0;
  stats.inputTokens = 0;
  stats.cachedTokens = 0;
  stats.hitRate = null;
  stats.warmupRequests = 0;
  stats.warmupSuccesses = 0;
  stats.warmupFailures = 0;
  stats.warmupInputTokens = 0;
  stats.warmupCachedTokens = 0;
  stats.lastUpdatedAt = null;
  stats.byProvider = {};
}
