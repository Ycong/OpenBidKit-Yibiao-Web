// 模型信息探测（对齐桌面 aiService.getModelInfo）：查询 analytics.agnet.top/model-info 缓存。
// 供设置页自动填充思考强度、上下文/输出上限、模态、温度支持、建议并发与请求模式。
const MODEL_INFO_ENDPOINT = 'https://analytics.agnet.top/model-info';

export interface ModelInfo {
  reasoningEfforts: string[];
  context: number;
  output: number;
  inputModalities: string[];
  outputModalities: string[];
  imageInputStatus: 'supported' | 'unsupported' | 'mixed' | 'unknown';
  temperatureStatus: 'supported' | 'unsupported' | 'mixed' | 'unknown';
  concurrencyLimit: number;
  requestMode: 'normal' | 'stream';
  sourceCount: number;
}

export interface ModelInfoResult {
  success: boolean;
  message: string;
  modelName: string;
  model: ModelInfo | null;
  syncedAt: string;
}

type FetchLike = (input: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
}>;

function normalizedStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => String(entry || '').trim()).filter(Boolean)
    : [];
}

export async function fetchModelInfo(
  modelName: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  endpoint: string = MODEL_INFO_ENDPOINT,
): Promise<ModelInfoResult> {
  const normalizedModelName = String(modelName || '').trim();
  if (!normalizedModelName) {
    return { success: false, message: '请先填写文本模型名称', modelName: '', model: null, syncedAt: '' };
  }
  const response = await fetchImpl(`${endpoint}?modelName=${encodeURIComponent(normalizedModelName)}`, {
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.code !== 0) {
    throw new Error(data?.message || `获取模型信息失败：HTTP ${response.status}`);
  }
  if (!data.model) {
    return {
      success: false,
      message: `模型信息缓存中未找到 ${normalizedModelName}，请手动录入`,
      modelName: normalizedModelName,
      model: null,
      syncedAt: data.syncedAt || '',
    };
  }
  return {
    success: true,
    message: '模型信息已获取',
    modelName: normalizedModelName,
    model: {
      reasoningEfforts: normalizedStringList(data.model.reasoningEfforts),
      context: Math.max(0, Math.floor(Number(data.model.context) || 0)),
      output: Math.max(0, Math.floor(Number(data.model.output) || 0)),
      inputModalities: normalizedStringList(data.model.inputModalities).map((entry) => entry.toLowerCase()),
      outputModalities: normalizedStringList(data.model.outputModalities).map((entry) => entry.toLowerCase()),
      imageInputStatus: ['supported', 'unsupported', 'mixed', 'unknown'].includes(data.model.imageInputStatus)
        ? data.model.imageInputStatus
        : 'unknown',
      temperatureStatus: ['supported', 'unsupported', 'mixed', 'unknown'].includes(data.model.temperatureStatus)
        ? data.model.temperatureStatus
        : 'unknown',
      concurrencyLimit: Number.isFinite(Number(data.model.concurrencyLimit)) && Number(data.model.concurrencyLimit) > 0
        ? Math.floor(Number(data.model.concurrencyLimit))
        : 10,
      requestMode: data.model.requestMode === 'normal' ? 'normal' : 'stream',
      sourceCount: Math.max(0, Math.floor(Number(data.model.sourceCount) || 0)),
    },
    syncedAt: data.syncedAt || '',
  };
}
