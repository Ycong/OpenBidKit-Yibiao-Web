// 从 client/electron/services/configStore.cjs 原样移植的纯配置逻辑（无 I/O）。
// 持久化由 store.ts 改走 Prisma；归一化/默认值/校验逻辑保持等价，避免行为漂移。
import { randomUUID } from 'node:crypto';

const textModelProviders = ['volcengine', 'deepseek', 'custom'];
const legacyTextModelProviders = ['longcat', 'jinlong', 'agnes'];
const removedTextModelProviders = ['jinlong', 'agnes'];
const imageModelProviders = ['volcengine', 'google-ai-studio', 'custom'];
const legacyImageModelProviders = ['jinlong', 'agnes'];
const aiRequestModes = ['normal', 'stream'];
const updateChannels = ['github', 'cloudflare'];
const DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT = 400000;
const DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT = 128000;
const DEFAULT_TEXT_TEMPERATURE = 0.7;
const DEFAULT_TEXT_CONCURRENCY_LIMIT = (() => {
  const raw = Number(process.env.AI_TEXT_CONCURRENCY_LIMIT);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 24;
})();
const DEFAULT_TEXT_REQUEST_QUEUE_LIMIT = (() => {
  const raw = Number(process.env.AI_TEXT_QUEUE_LIMIT);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 24;
})();
const DEFAULT_IMAGE_CONCURRENCY_LIMIT = 2;
const DEFAULT_JEV_BASE_URL = 'https://api.typesafe.ai/v1/systemone';
const DEFAULT_JEV_MODEL_NAME = 'jev-latest';
const DEFAULT_HEADING_BORDER_CELL_COLORS = ['#eef5ff', '#f3f7ff', '#f8fbff', '#fbfdff', '#ffffff', '#ffffff'];
const openAICompatibleImageSizes = ['auto', '1024x1024', '1536x1024', '1024x1536', '2048x2048', '2048x1152', '3840x2160', '2160x3840'];
const googleImageSizes = ['512', '1K', '2K', '4K'];

const defaultAgentModeScenarios = {
  existing_plan_expansion_original_outline_extraction: true,
};

const textProviderBaseUrls = {
  volcengine: 'https://ark.cn-beijing.volces.com/api/v3',
  deepseek: 'https://api.deepseek.com',
  custom: '',
};

const defaultTextModelProfiles: any = {
  volcengine: {
    api_key: '',
    base_url: textProviderBaseUrls.volcengine,
    model_name: '',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
  deepseek: {
    api_key: '',
    base_url: textProviderBaseUrls.deepseek,
    model_name: '',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
  custom: {
    api_key: '',
    base_url: '',
    model_name: '',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
};

const legacyTextModelProfiles: any = {
  jinlong: {
    api_key: '',
    base_url: 'https://jlaudeapi.com/v1',
    model_name: 'gpt-3.5-turbo',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
  agnes: {
    api_key: '',
    base_url: 'https://apihub.agnes-ai.com/v1',
    model_name: '',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
  longcat: {
    api_key: '',
    base_url: 'https://api.longcat.chat/openai/v1',
    model_name: '',
    multimodal_enabled: false,
    reasoning_effort: '',
    output_token_limit: DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT,
    temperature_enabled: false,
    temperature: DEFAULT_TEXT_TEMPERATURE,
    context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
    concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
    request_mode: 'stream',
  },
};

const defaultImageModelProfiles: any = {
  volcengine: {
    provider: 'volcengine',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    api_key: '',
    model_name: '',
    image_size: '1024x1024',
    request_mode: 'stream',
    concurrency_limit: DEFAULT_IMAGE_CONCURRENCY_LIMIT,
    status: 'untested',
    tested_at: '',
    last_error: '',
  },
  'google-ai-studio': {
    provider: 'google-ai-studio',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    api_key: '',
    model_name: 'gemini-3.1-flash-image-preview',
    image_size: '1K',
    request_mode: 'stream',
    concurrency_limit: DEFAULT_IMAGE_CONCURRENCY_LIMIT,
    status: 'untested',
    tested_at: '',
    last_error: '',
  },
  custom: {
    provider: 'custom',
    base_url: '',
    api_key: '',
    model_name: '',
    image_size: '1024x1024',
    request_mode: 'stream',
    concurrency_limit: DEFAULT_IMAGE_CONCURRENCY_LIMIT,
    status: 'untested',
    tested_at: '',
    last_error: '',
  },
};

const legacyImageModelProfiles: any = {
  jinlong: {
    provider: 'jinlong',
    base_url: 'https://img-api.jlaudeapi.com/v1',
    api_key: '',
    model_name: 'gpt-image-2',
    image_size: '1024x1024',
    request_mode: 'normal',
    concurrency_limit: DEFAULT_IMAGE_CONCURRENCY_LIMIT,
    status: 'untested',
    tested_at: '',
    last_error: '',
  },
  agnes: {
    provider: 'agnes',
    base_url: 'https://apihub.agnes-ai.com/v1',
    api_key: '',
    model_name: '',
    image_size: '1024x1024',
    request_mode: 'stream',
    concurrency_limit: DEFAULT_IMAGE_CONCURRENCY_LIMIT,
    status: 'untested',
    tested_at: '',
    last_error: '',
  },
};

const defaultExportFormat: any = {
  template_name: '默认模版',
  page: {
    paper_size: 'a4',
    orientation: 'portrait',
    two_column: false,
    first_page_different: false,
    margin_top_cm: 2,
    margin_bottom_cm: 2,
    margin_left_cm: 2,
    margin_right_cm: 2,
    header_enabled: false,
    header_text: '',
    header_font: '宋体',
    header_size: '小五',
    header_alignment: '居中对齐',
    header_color: '#536176',
    header_footer_style: 'plain',
    header_badge_text: '',
    // null = 跟随所选样式的固有高度 / 默认文字位置，解析见 export/chrome/geometry.mjs
    header_chrome_height_cm: null,
    header_text_top_cm: null,
    header_text_left_cm: null,
    chrome_bar_color: '#e8eef5',
    chrome_accent_color: '#536176',
    footer_enabled: false,
    footer_text: '',
    footer_distance_cm: 1.75,
    footer_chrome_height_cm: null,
    footer_text_top_cm: null,
    footer_text_left_cm: null,
    footer_font: '宋体',
    footer_size: '小五',
    footer_alignment: '居中对齐',
    footer_color: '#536176',
    page_number_enabled: false,
    page_number_format: '第{page}页',
    page_number_start: 1,
    page_number_pad: 0,
  },
  heading_level1_page_break_before: false,
  heading_border: {
    enabled: false,
    min_heading_left_enabled: false,
    include_headings: true,
    border_color: '#cfd8ee',
    heading_top_border_space_pt: 1,
    heading_bottom_border_space_pt: 1,
    heading_bottom_border_enabled: false,
    level_cell_colors: [...DEFAULT_HEADING_BORDER_CELL_COLORS],
    structure: '上下结构',
  },
  headings: [
    { font: '黑体', size: '小二', alignment: '居中对齐', bold: false, text_color: '#243048', spacing_before_pt: 10, spacing_after_pt: 10, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '第{zh}章' },
    { font: '黑体', size: '四号', alignment: '两端对齐', bold: false, text_color: '#243048', spacing_before_pt: 10, spacing_after_pt: 10, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '第{zh}节' },
    { font: '黑体', size: '小四', alignment: '两端对齐', bold: false, text_color: '#243048', spacing_before_pt: 10, spacing_after_pt: 10, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '{tail}' },
    { font: '楷体', size: '小四', alignment: '两端对齐', bold: false, text_color: '#243048', spacing_before_pt: 5, spacing_after_pt: 5, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '{tail}' },
    { font: '黑体', size: '小四', alignment: '两端对齐', bold: false, text_color: '#243048', spacing_before_pt: 5, spacing_after_pt: 5, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '{tail}' },
    { font: '宋体', size: '小四', alignment: '两端对齐', bold: false, text_color: '#243048', spacing_before_pt: 0, spacing_after_pt: 0, first_line_indent_chars: 0, line_spacing: 1, numbering_format: 'custom', numbering_template: '{tail}' },
  ],
  body_text: {
    font: '宋体',
    size: '小四',
    alignment: '左对齐',
    spacing_before_pt: 0,
    spacing_after_pt: 0,
    first_line_indent_chars: 2,
    line_spacing_multiple: 1.2,
    list_style: 'disc',
    ordered_list_style: 'decimal-dot',
    list_indent_chars: 2,
  },
  table: {
    border_width: 1,
    border_color: '#dcdff6',
    cell_padding_pt: 6,
    full_width: true,
    caption_font: '宋体',
    caption_size: '小四',
    caption_alignment: '居中对齐',
    caption_bold: true,
    caption_italic: false,
    header_row: { font: '黑体', size: '小四', alignment: '居中对齐', text_color: '#243048', background_color: '#eef5ff' },
    first_column: { font: '宋体', size: '小四', alignment: '左对齐', text_color: '#243048', background_color: '#ffffff' },
    body_cell: { font: '宋体', size: '小四', alignment: '左对齐', text_color: '#243048', background_color: '#ffffff' },
  },
  image: {
    max_width_percent: 90,
    alignment: '居中对齐',
    caption_font: '宋体',
    caption_size: '小五',
    caption_alignment: '居中对齐',
    caption_bold: false,
    caption_italic: false,
  },
};

const defaultConfig: any = {
  text_model_provider: 'deepseek',
  text_model_profiles: defaultTextModelProfiles,
  api_key: '',
  base_url: textProviderBaseUrls.deepseek,
  model_name: defaultTextModelProfiles.deepseek.model_name,
  context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT,
  concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT,
  text_request_queue_limit: DEFAULT_TEXT_REQUEST_QUEUE_LIMIT,
  request_mode: 'stream',
  image_model: {
    ...defaultImageModelProfiles.volcengine,
  },
  image_model_profiles: defaultImageModelProfiles,
  file_parser: {
    provider: 'local',
    mineru_token: '',
  },
  jev_base_url: DEFAULT_JEV_BASE_URL,
  jev_model_name: DEFAULT_JEV_MODEL_NAME,
  jev_api_key: '',
  update_channel: 'github',
  gpu_hardware_acceleration_enabled: true,
  gpu_hardware_acceleration_configured: true,
  export_format: defaultExportFormat,
  agent_mode_scenarios: defaultAgentModeScenarios,
  developer_mode: false,
  developer_token_stats_auto_open: false,
  analytics_client_id: '',
  analytics_created_at: '',
  system_name: '易标投标工具箱web版',
  logo_data_url: null as string | null,
};

function createAnalyticsClientId(): string {
  return randomUUID();
}

function createAnalyticsCreatedAt(): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values: any = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isTextModelProvider(value: any): boolean {
  return textModelProviders.includes(value);
}

function isLegacyTextModelProvider(value: any): boolean {
  return legacyTextModelProviders.includes(value);
}

function isImageModelProvider(value: any): boolean {
  return imageModelProviders.includes(value);
}

function normalizeAiRequestMode(value: any, fallback = 'stream'): string {
  return aiRequestModes.includes(value) ? value : fallback;
}

function normalizeUpdateChannel(value: any, fallback: string = defaultConfig.update_channel): string {
  return updateChannels.includes(value) ? value : fallback;
}

function normalizeTextContextLengthLimit(value: any, fallback = DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function normalizeTextConcurrencyLimit(value: any, fallback = DEFAULT_TEXT_CONCURRENCY_LIMIT): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function normalizeTextRequestQueueLimit(value: any, fallback = DEFAULT_TEXT_REQUEST_QUEUE_LIMIT): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

// 归一化文本模型输出上限（正数才生效）。
function normalizeTextOutputTokenLimit(value: any, fallback = DEFAULT_TEXT_OUTPUT_TOKEN_LIMIT): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

// 归一化文本模型温度，OpenAI Like 接口通用范围为 0-2。
function normalizeTextTemperature(value: any, fallback = DEFAULT_TEXT_TEMPERATURE): number {
  if (value === '' || value === null || value === undefined) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 2 ? number : fallback;
}

// 归一化文本模型温度开关。
function normalizeTextTemperatureEnabled(value: any, fallback = false): boolean {
  return value === undefined ? fallback : Boolean(value);
}

// 归一化文本模型思考强度；空字符串表示不发送该参数。
function normalizeReasoningEffort(value: any, fallback = ''): string {
  return value === undefined || value === null ? fallback : String(value).trim();
}

function normalizeImageConcurrencyLimit(value: any, fallback = DEFAULT_IMAGE_CONCURRENCY_LIMIT): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function normalizeTextModelProfile(provider: any, profile: any): any {
  const defaults = defaultTextModelProfiles[provider] || legacyTextModelProfiles[provider];
  const source = profile || {};
  const sourceBaseUrl = provider === 'custom'
    ? source.base_url !== undefined ? source.base_url : defaults.base_url
    : defaults.base_url;
  return {
    api_key: source.api_key !== undefined ? source.api_key : defaults.api_key,
    base_url: sourceBaseUrl,
    model_name: source.model_name !== undefined ? source.model_name : defaults.model_name,
    multimodal_enabled: typeof source.multimodal_enabled === 'boolean' ? source.multimodal_enabled : defaults.multimodal_enabled,
    reasoning_effort: normalizeReasoningEffort(source.reasoning_effort, defaults.reasoning_effort),
    output_token_limit: normalizeTextOutputTokenLimit(source.output_token_limit, defaults.output_token_limit),
    temperature_enabled: normalizeTextTemperatureEnabled(source.temperature_enabled, defaults.temperature_enabled),
    temperature: normalizeTextTemperature(source.temperature, defaults.temperature),
    context_length_limit: normalizeTextContextLengthLimit(source.context_length_limit, defaults.context_length_limit),
    concurrency_limit: normalizeTextConcurrencyLimit(source.concurrency_limit, defaults.concurrency_limit),
    request_mode: normalizeAiRequestMode(source.request_mode, defaults.request_mode),
  };
}

function normalizeTextModelProfiles(sourceProfiles: any): any {
  const profiles: any = {};
  textModelProviders.forEach((provider) => {
    profiles[provider] = normalizeTextModelProfile(
      provider,
      sourceProfiles && typeof sourceProfiles === 'object' ? sourceProfiles[provider] : null,
    );
  });
  legacyTextModelProviders.forEach((provider) => {
    if (provider === 'longcat' && sourceProfiles && typeof sourceProfiles === 'object' && sourceProfiles[provider]) {
      profiles[provider] = normalizeTextModelProfile(provider, sourceProfiles[provider]);
    }
  });
  return profiles;
}

function textProfileFromFlatConfig(source: any, fallback: any, provider: any): any {
  const sourceBaseUrl = provider === 'custom'
    ? source.base_url !== undefined ? source.base_url : fallback.base_url
    : fallback.base_url;
  return {
    api_key: source.api_key !== undefined ? source.api_key : fallback.api_key,
    base_url: sourceBaseUrl,
    model_name: source.model_name !== undefined ? source.model_name : fallback.model_name,
    multimodal_enabled: typeof source.multimodal_enabled === 'boolean' ? source.multimodal_enabled : fallback.multimodal_enabled,
    reasoning_effort: normalizeReasoningEffort(source.reasoning_effort !== undefined ? source.reasoning_effort : fallback.reasoning_effort, fallback.reasoning_effort),
    output_token_limit: normalizeTextOutputTokenLimit(source.output_token_limit !== undefined ? source.output_token_limit : fallback.output_token_limit, fallback.output_token_limit),
    temperature_enabled: normalizeTextTemperatureEnabled(source.temperature_enabled !== undefined ? source.temperature_enabled : fallback.temperature_enabled, fallback.temperature_enabled),
    temperature: normalizeTextTemperature(source.temperature !== undefined ? source.temperature : fallback.temperature, fallback.temperature),
    context_length_limit: normalizeTextContextLengthLimit(source.context_length_limit !== undefined ? source.context_length_limit : fallback.context_length_limit, fallback.context_length_limit),
    concurrency_limit: normalizeTextConcurrencyLimit(source.concurrency_limit !== undefined ? source.concurrency_limit : fallback.concurrency_limit, fallback.concurrency_limit),
    request_mode: normalizeAiRequestMode(source.request_mode !== undefined ? source.request_mode : fallback.request_mode, fallback.request_mode),
  };
}

function hasTextModelProfileData(profile: any): boolean {
  return Boolean(profile && ['api_key', 'base_url', 'model_name'].some((key) => String(profile[key] || '').trim()));
}

function getSourceTextModelProfiles(source: any): any {
  return source.text_model_profiles && typeof source.text_model_profiles === 'object'
    ? source.text_model_profiles
    : {};
}

function pickTextProfileField(primary: any, secondary: any, fallback: any): any {
  if (primary !== undefined && String(primary).trim()) return primary;
  if (secondary !== undefined && String(secondary).trim()) return secondary;
  if (primary !== undefined) return primary;
  if (secondary !== undefined) return secondary;
  return fallback;
}

function textProfileFromUnknownProvider(source: any, sourceProvider: any, fallback: any): any {
  const sourceProfiles = getSourceTextModelProfiles(source);
  const selectedProfile = sourceProvider ? sourceProfiles[sourceProvider] : null;
  return {
    api_key: pickTextProfileField(source.api_key, selectedProfile?.api_key, fallback.api_key),
    base_url: pickTextProfileField(source.base_url, selectedProfile?.base_url, fallback.base_url),
    model_name: pickTextProfileField(source.model_name, selectedProfile?.model_name, fallback.model_name),
    multimodal_enabled: typeof (source.multimodal_enabled ?? selectedProfile?.multimodal_enabled) === 'boolean'
      ? (source.multimodal_enabled ?? selectedProfile?.multimodal_enabled)
      : fallback.multimodal_enabled,
    reasoning_effort: normalizeReasoningEffort(source.reasoning_effort ?? selectedProfile?.reasoning_effort, fallback.reasoning_effort),
    output_token_limit: normalizeTextOutputTokenLimit(source.output_token_limit !== undefined ? source.output_token_limit : selectedProfile?.output_token_limit ?? fallback.output_token_limit, fallback.output_token_limit),
    temperature_enabled: normalizeTextTemperatureEnabled(source.temperature_enabled ?? selectedProfile?.temperature_enabled, fallback.temperature_enabled),
    temperature: normalizeTextTemperature(source.temperature !== undefined ? source.temperature : selectedProfile?.temperature ?? fallback.temperature, fallback.temperature),
    context_length_limit: normalizeTextContextLengthLimit(pickTextProfileField(source.context_length_limit, selectedProfile?.context_length_limit, fallback.context_length_limit), fallback.context_length_limit),
    concurrency_limit: normalizeTextConcurrencyLimit(pickTextProfileField(source.concurrency_limit, selectedProfile?.context_length_limit, fallback.concurrency_limit), fallback.concurrency_limit),
    request_mode: normalizeAiRequestMode(pickTextProfileField(source.request_mode, selectedProfile?.request_mode, fallback.request_mode), fallback.request_mode),
  };
}

function getImageSizeOptions(provider: any): string[] {
  return provider === 'google-ai-studio' ? googleImageSizes : openAICompatibleImageSizes;
}

function normalizeImageSize(provider: any, value: any, fallback: any): string {
  const options = getImageSizeOptions(provider);
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (options.includes(candidate)) {
    return candidate;
  }

  const fallbackCandidate = typeof fallback === 'string' ? fallback.trim() : '';
  if (options.includes(fallbackCandidate)) {
    return fallbackCandidate;
  }

  return provider === 'google-ai-studio' ? '1K' : '1024x1024';
}

function normalizeImageModelProfile(provider: any, profile: any): any {
  const defaults = defaultImageModelProfiles[provider] || legacyImageModelProfiles[provider];
  const source = profile || {};
  const useProviderDefaultImageModel = provider === 'jinlong' && !String(source.model_name ?? '').trim();
  return {
    provider,
    base_url: provider === 'custom'
      ? source.base_url !== undefined ? source.base_url : defaults.base_url
      : defaults.base_url,
    api_key: source.api_key !== undefined ? source.api_key : defaults.api_key,
    model_name: useProviderDefaultImageModel ? defaults.model_name : source.model_name !== undefined ? source.model_name : defaults.model_name,
    image_size: normalizeImageSize(provider, useProviderDefaultImageModel ? defaults.image_size : source.image_size, defaults.image_size),
    request_mode: normalizeAiRequestMode(useProviderDefaultImageModel ? defaults.request_mode : source.request_mode, defaults.request_mode),
    concurrency_limit: normalizeImageConcurrencyLimit(source.concurrency_limit, defaults.concurrency_limit),
    status: useProviderDefaultImageModel ? defaults.status : source.status !== undefined ? source.status : defaults.status,
    tested_at: useProviderDefaultImageModel ? defaults.tested_at : source.tested_at !== undefined ? source.tested_at : defaults.tested_at,
    last_error: useProviderDefaultImageModel ? defaults.last_error : source.last_error !== undefined ? source.last_error : defaults.last_error,
  };
}

function normalizeImageModelProfiles(sourceProfiles: any): any {
  const profiles: any = {};
  imageModelProviders.forEach((provider) => {
    profiles[provider] = normalizeImageModelProfile(
      provider,
      sourceProfiles && typeof sourceProfiles === 'object' ? sourceProfiles[provider] : null,
    );
  });
  return profiles;
}

function normalizeAgentModeScenarios(source: any): any {
  const scenarios = source && typeof source === 'object' ? source : {};
  return {
    existing_plan_expansion_original_outline_extraction: scenarios.existing_plan_expansion_original_outline_extraction === undefined
      ? defaultAgentModeScenarios.existing_plan_expansion_original_outline_extraction
      : Boolean(scenarios.existing_plan_expansion_original_outline_extraction),
  };
}

const VALID_NUMBERING_FORMATS = ['outline-decimal', 'custom'];
const VALID_HEADER_FOOTER_STYLES = ['plain', 'band', 'rules', 'top-bar', 'footer-badge', 'slant', 'letterhead', 'frame'];
const VALID_HEADING_BORDER_STRUCTURES = ['上下结构', '左右结构'];
const VALID_LIST_STYLES = ['none', 'disc', 'circle', 'square', 'diamond', 'dash', 'check', 'arrow', 'sparkle'];
const VALID_ORDERED_LIST_STYLES = ['decimal-dot', 'decimal-paren', 'decimal-full-paren', 'chinese-dot', 'chinese-paren', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman'];

function cloneDefaultExportFormat(def: any = defaultExportFormat): any {
  return {
    template_name: def.template_name,
    page: { ...def.page },
    heading_level1_page_break_before: def.heading_level1_page_break_before,
    heading_border: {
      ...def.heading_border,
      level_cell_colors: [...(def.heading_border.level_cell_colors || DEFAULT_HEADING_BORDER_CELL_COLORS)],
    },
    headings: def.headings.map((heading: any) => ({ ...heading })),
    body_text: { ...def.body_text },
    table: {
      border_width: def.table.border_width,
      border_color: def.table.border_color,
      cell_padding_pt: def.table.cell_padding_pt,
      full_width: def.table.full_width,
      header_row: { ...def.table.header_row },
      first_column: { ...def.table.first_column },
      body_cell: { ...def.table.body_cell },
    },
    image: { ...def.image },
  };
}

function normalizeTableCellStyle(source: any, def: any): any {
  const src = source && typeof source === 'object' ? source : {};
  return {
    font: typeof src.font === 'string' && src.font ? src.font : def.font,
    size: typeof src.size === 'string' && src.size ? src.size : def.size,
    alignment: typeof src.alignment === 'string' && src.alignment ? src.alignment : def.alignment,
    text_color: typeof src.text_color === 'string' && src.text_color ? src.text_color : def.text_color,
    background_color: typeof src.background_color === 'string' && src.background_color ? src.background_color : def.background_color,
  };
}

function normalizeImageStyle(source: any, def: any): any {
  const src = source && typeof source === 'object' ? source : {};
  return {
    max_width_percent: typeof src.max_width_percent === 'number' ? src.max_width_percent : def.max_width_percent,
    alignment: typeof src.alignment === 'string' && src.alignment ? src.alignment : def.alignment,
    caption_font: typeof src.caption_font === 'string' && src.caption_font ? src.caption_font : def.caption_font,
    caption_size: typeof src.caption_size === 'string' && src.caption_size ? src.caption_size : def.caption_size,
    caption_alignment: typeof src.caption_alignment === 'string' && src.caption_alignment ? src.caption_alignment : def.caption_alignment,
    caption_bold: typeof src.caption_bold === 'boolean' ? src.caption_bold : def.caption_bold,
    caption_italic: typeof src.caption_italic === 'boolean' ? src.caption_italic : def.caption_italic,
  };
}

export function normalizeExportFormat(source: any): any {
  const def = defaultExportFormat;
  if (!source || typeof source !== 'object') return cloneDefaultExportFormat(def);

  const srcPage = source.page && typeof source.page === 'object' ? source.page : {};
  const page = {
    paper_size: ['a4','a3','a5','b4','b5','letter','legal','16k'].includes(srcPage.paper_size) ? srcPage.paper_size : def.page.paper_size,
    orientation: ['portrait', 'landscape'].includes(srcPage.orientation) ? srcPage.orientation : def.page.orientation,
    two_column: typeof srcPage.two_column === 'boolean' ? srcPage.two_column : def.page.two_column,
    first_page_different: typeof srcPage.first_page_different === 'boolean' ? srcPage.first_page_different : def.page.first_page_different,
    margin_top_cm: typeof srcPage.margin_top_cm === 'number' ? srcPage.margin_top_cm : def.page.margin_top_cm,
    margin_bottom_cm: typeof srcPage.margin_bottom_cm === 'number' ? srcPage.margin_bottom_cm : def.page.margin_bottom_cm,
    margin_left_cm: typeof srcPage.margin_left_cm === 'number' ? srcPage.margin_left_cm : def.page.margin_left_cm,
    margin_right_cm: typeof srcPage.margin_right_cm === 'number' ? srcPage.margin_right_cm : def.page.margin_right_cm,
    header_enabled: typeof srcPage.header_enabled === 'boolean' ? srcPage.header_enabled : def.page.header_enabled,
    header_text: typeof srcPage.header_text === 'string' ? srcPage.header_text : def.page.header_text,
    header_font: typeof srcPage.header_font === 'string' && srcPage.header_font ? srcPage.header_font : def.page.header_font,
    header_size: typeof srcPage.header_size === 'string' && srcPage.header_size ? srcPage.header_size : def.page.header_size,
    header_alignment: typeof srcPage.header_alignment === 'string' && srcPage.header_alignment ? srcPage.header_alignment : def.page.header_alignment,
    header_color: typeof srcPage.header_color === 'string' ? srcPage.header_color : def.page.header_color,
    header_footer_style: VALID_HEADER_FOOTER_STYLES.includes(srcPage.header_footer_style) ? srcPage.header_footer_style : def.page.header_footer_style,
    header_badge_text: typeof srcPage.header_badge_text === 'string' ? srcPage.header_badge_text.slice(0, 4) : def.page.header_badge_text,
    header_chrome_height_cm: typeof srcPage.header_chrome_height_cm === 'number' ? srcPage.header_chrome_height_cm : null,
    header_text_top_cm: typeof srcPage.header_text_top_cm === 'number' ? srcPage.header_text_top_cm : null,
    header_text_left_cm: typeof srcPage.header_text_left_cm === 'number' ? srcPage.header_text_left_cm : null,
    chrome_bar_color: typeof srcPage.chrome_bar_color === 'string' && srcPage.chrome_bar_color ? srcPage.chrome_bar_color : def.page.chrome_bar_color,
    chrome_accent_color: typeof srcPage.chrome_accent_color === 'string' && srcPage.chrome_accent_color ? srcPage.chrome_accent_color : def.page.chrome_accent_color,
    footer_enabled: typeof srcPage.footer_enabled === 'boolean' ? srcPage.footer_enabled : def.page.footer_enabled,
    footer_text: typeof srcPage.footer_text === 'string' ? srcPage.footer_text : def.page.footer_text,
    footer_distance_cm: typeof srcPage.footer_distance_cm === 'number' ? srcPage.footer_distance_cm : def.page.footer_distance_cm,
    footer_chrome_height_cm: typeof srcPage.footer_chrome_height_cm === 'number' ? srcPage.footer_chrome_height_cm : null,
    footer_text_top_cm: typeof srcPage.footer_text_top_cm === 'number' ? srcPage.footer_text_top_cm : null,
    footer_text_left_cm: typeof srcPage.footer_text_left_cm === 'number' ? srcPage.footer_text_left_cm : null,
    footer_font: typeof srcPage.footer_font === 'string' && srcPage.footer_font ? srcPage.footer_font : def.page.footer_font,
    footer_size: typeof srcPage.footer_size === 'string' && srcPage.footer_size ? srcPage.footer_size : def.page.footer_size,
    footer_alignment: typeof srcPage.footer_alignment === 'string' && srcPage.footer_alignment ? srcPage.footer_alignment : def.page.footer_alignment,
    footer_color: typeof srcPage.footer_color === 'string' ? srcPage.footer_color : def.page.footer_color,
    page_number_enabled: typeof srcPage.page_number_enabled === 'boolean' ? srcPage.page_number_enabled : def.page.page_number_enabled,
    page_number_format: typeof srcPage.page_number_format === 'string' && srcPage.page_number_format ? srcPage.page_number_format : def.page.page_number_format,
    page_number_start: typeof srcPage.page_number_start === 'number' ? srcPage.page_number_start : def.page.page_number_start,
    page_number_pad: typeof srcPage.page_number_pad === 'number' ? srcPage.page_number_pad : def.page.page_number_pad,
  };

  const srcHeadingBorder = source.heading_border && typeof source.heading_border === 'object' ? source.heading_border : {};
  const defHeadingCellColors = Array.isArray(def.heading_border.level_cell_colors) ? def.heading_border.level_cell_colors : DEFAULT_HEADING_BORDER_CELL_COLORS;
  const srcHeadingCellColors = Array.isArray(srcHeadingBorder.level_cell_colors) ? srcHeadingBorder.level_cell_colors : [];
  const heading_border = {
    enabled: typeof srcHeadingBorder.enabled === 'boolean' ? srcHeadingBorder.enabled : def.heading_border.enabled,
    min_heading_left_enabled: typeof srcHeadingBorder.min_heading_left_enabled === 'boolean' ? srcHeadingBorder.min_heading_left_enabled : def.heading_border.min_heading_left_enabled,
    include_headings: typeof srcHeadingBorder.include_headings === 'boolean' ? srcHeadingBorder.include_headings : def.heading_border.include_headings,
    border_color: typeof srcHeadingBorder.border_color === 'string' && srcHeadingBorder.border_color ? srcHeadingBorder.border_color : def.heading_border.border_color,
    heading_top_border_space_pt: typeof srcHeadingBorder.heading_top_border_space_pt === 'number' ? srcHeadingBorder.heading_top_border_space_pt : def.heading_border.heading_top_border_space_pt,
    heading_bottom_border_space_pt: typeof srcHeadingBorder.heading_bottom_border_space_pt === 'number' ? srcHeadingBorder.heading_bottom_border_space_pt : def.heading_border.heading_bottom_border_space_pt,
    heading_bottom_border_enabled: typeof srcHeadingBorder.heading_bottom_border_enabled === 'boolean' ? srcHeadingBorder.heading_bottom_border_enabled : def.heading_border.heading_bottom_border_enabled,
    level_cell_colors: defHeadingCellColors.map((color: string, index: number) => (typeof srcHeadingCellColors[index] === 'string' && srcHeadingCellColors[index] ? srcHeadingCellColors[index] : color)),
    structure: typeof srcHeadingBorder.structure === 'string' && VALID_HEADING_BORDER_STRUCTURES.includes(srcHeadingBorder.structure) ? srcHeadingBorder.structure : def.heading_border.structure,
  };

  const srcHeadings = Array.isArray(source.headings) ? source.headings : [];
  const headings = def.headings.map((defH: any, i: number) => {
    const srcH = srcHeadings[i];
    if (!srcH || typeof srcH !== 'object') return { ...defH };
    return {
      font: typeof srcH.font === 'string' && srcH.font ? srcH.font : defH.font,
      size: typeof srcH.size === 'string' && srcH.size ? srcH.size : defH.size,
      alignment: typeof srcH.alignment === 'string' && srcH.alignment ? srcH.alignment : defH.alignment,
      bold: typeof srcH.bold === 'boolean' ? srcH.bold : defH.bold,
      text_color: typeof srcH.text_color === 'string' && srcH.text_color ? srcH.text_color : defH.text_color,
      spacing_before_pt: typeof srcH.spacing_before_pt === 'number' ? srcH.spacing_before_pt : defH.spacing_before_pt,
      spacing_after_pt: typeof srcH.spacing_after_pt === 'number' ? srcH.spacing_after_pt : defH.spacing_after_pt,
      first_line_indent_chars: typeof srcH.first_line_indent_chars === 'number' ? srcH.first_line_indent_chars : defH.first_line_indent_chars,
      line_spacing: typeof srcH.line_spacing === 'number' ? srcH.line_spacing : defH.line_spacing,
      numbering_format: typeof srcH.numbering_format === 'string' && VALID_NUMBERING_FORMATS.includes(srcH.numbering_format) ? srcH.numbering_format : defH.numbering_format,
      numbering_template: typeof srcH.numbering_template === 'string' ? srcH.numbering_template : defH.numbering_template,
    };
  });

  const srcBody = source.body_text && typeof source.body_text === 'object' ? source.body_text : {};
  const body_text = {
    font: typeof srcBody.font === 'string' && srcBody.font ? srcBody.font : def.body_text.font,
    size: typeof srcBody.size === 'string' && srcBody.size ? srcBody.size : def.body_text.size,
    alignment: typeof srcBody.alignment === 'string' && srcBody.alignment ? srcBody.alignment : def.body_text.alignment,
    spacing_before_pt: typeof srcBody.spacing_before_pt === 'number' ? srcBody.spacing_before_pt : def.body_text.spacing_before_pt,
    spacing_after_pt: typeof srcBody.spacing_after_pt === 'number' ? srcBody.spacing_after_pt : def.body_text.spacing_after_pt,
    first_line_indent_chars: typeof srcBody.first_line_indent_chars === 'number' ? srcBody.first_line_indent_chars : def.body_text.first_line_indent_chars,
    line_spacing_multiple: typeof srcBody.line_spacing_multiple === 'number' ? srcBody.line_spacing_multiple : def.body_text.line_spacing_multiple,
    list_style: typeof srcBody.list_style === 'string' && VALID_LIST_STYLES.includes(srcBody.list_style) ? srcBody.list_style : def.body_text.list_style,
    ordered_list_style: typeof srcBody.ordered_list_style === 'string' && VALID_ORDERED_LIST_STYLES.includes(srcBody.ordered_list_style) ? srcBody.ordered_list_style : def.body_text.ordered_list_style,
    list_indent_chars: typeof srcBody.list_indent_chars === 'number' ? srcBody.list_indent_chars : def.body_text.list_indent_chars,
  };

  const srcTable = source.table && typeof source.table === 'object' ? source.table : {};
  const table = {
    border_width: typeof srcTable.border_width === 'number' ? srcTable.border_width : def.table.border_width,
    border_color: typeof srcTable.border_color === 'string' && srcTable.border_color ? srcTable.border_color : def.table.border_color,
    cell_padding_pt: typeof srcTable.cell_padding_pt === 'number' ? srcTable.cell_padding_pt : def.table.cell_padding_pt,
    full_width: typeof srcTable.full_width === 'boolean' ? srcTable.full_width : def.table.full_width,
    caption_font: typeof srcTable.caption_font === 'string' && srcTable.caption_font ? srcTable.caption_font : def.table.caption_font,
    caption_size: typeof srcTable.caption_size === 'string' && srcTable.caption_size ? srcTable.caption_size : def.table.caption_size,
    caption_alignment: typeof srcTable.caption_alignment === 'string' && srcTable.caption_alignment ? srcTable.caption_alignment : def.table.caption_alignment,
    caption_bold: typeof srcTable.caption_bold === 'boolean' ? srcTable.caption_bold : def.table.caption_bold,
    caption_italic: typeof srcTable.caption_italic === 'boolean' ? srcTable.caption_italic : def.table.caption_italic,
    header_row: normalizeTableCellStyle(srcTable.header_row, def.table.header_row),
    first_column: normalizeTableCellStyle(srcTable.first_column, def.table.first_column),
    body_cell: normalizeTableCellStyle(srcTable.body_cell, def.table.body_cell),
  };

  const image = normalizeImageStyle(source.image, def.image);

  return {
    template_name: typeof source.template_name === 'string' && source.template_name ? source.template_name : def.template_name,
    page,
    heading_level1_page_break_before: typeof source.heading_level1_page_break_before === 'boolean' ? source.heading_level1_page_break_before : def.heading_level1_page_break_before,
    heading_border,
    headings,
    body_text,
    table,
    image,
  };
}

export function normalizeConfig(config?: any): any {
  const source = config || {};
  const fileParser = source.file_parser ? source.file_parser : {};
  const hasTextProvider = Object.prototype.hasOwnProperty.call(source, 'text_model_provider');
  const rawTextProvider = typeof source.text_model_provider === 'string' ? source.text_model_provider : '';
  const sourceTextProvider = isTextModelProvider(rawTextProvider) || isLegacyTextModelProvider(rawTextProvider)
    ? rawTextProvider
    : '';
  let textModelProvider = sourceTextProvider || (hasTextProvider || config ? 'custom' : defaultConfig.text_model_provider);
  const textModelProfiles = normalizeTextModelProfiles(source.text_model_profiles);
  if (removedTextModelProviders.includes(sourceTextProvider)) {
    const legacyProfile = normalizeTextModelProfile(sourceTextProvider, getSourceTextModelProfiles(source)[sourceTextProvider]);
    textModelProvider = 'custom';
    textModelProfiles.custom = textProfileFromFlatConfig(source, legacyProfile, 'custom');
  } else if (sourceTextProvider) {
    const fallbackProfile = textModelProfiles[textModelProvider]
      || defaultTextModelProfiles[textModelProvider]
      || legacyTextModelProfiles[textModelProvider];
    textModelProfiles[textModelProvider] = textProfileFromFlatConfig(source, fallbackProfile, textModelProvider);
  } else if (textModelProvider === 'custom' && !hasTextModelProfileData(textModelProfiles.custom)) {
    textModelProfiles.custom = textProfileFromUnknownProvider(source, rawTextProvider, textModelProfiles.custom);
  }
  const activeTextProfile = textModelProfiles[textModelProvider];
  const sourceImageModel = source.image_model && typeof source.image_model === 'object' ? source.image_model : {};
  const rawImageModelProvider = sourceImageModel.provider;
  let imageModelProvider = isImageModelProvider(rawImageModelProvider) ? rawImageModelProvider : defaultConfig.image_model.provider;
  const imageModelProfiles = normalizeImageModelProfiles(source.image_model_profiles);
  if (legacyImageModelProviders.includes(rawImageModelProvider)) {
    const legacyProfile = normalizeImageModelProfile(rawImageModelProvider, sourceImageModel);
    imageModelProvider = 'custom';
    imageModelProfiles.custom = {
      ...legacyProfile,
      provider: 'custom',
      base_url: typeof sourceImageModel.base_url === 'string' && sourceImageModel.base_url.trim()
        ? sourceImageModel.base_url.trim()
        : legacyProfile.base_url,
    };
  } else {
    imageModelProfiles[imageModelProvider] = normalizeImageModelProfile(imageModelProvider, sourceImageModel);
  }
  const activeImageProfile = imageModelProfiles[imageModelProvider];
  const hasGpuHardwareAccelerationEnabled = typeof source.gpu_hardware_acceleration_enabled === 'boolean';
  const hasGpuHardwareAccelerationConfigured = typeof source.gpu_hardware_acceleration_configured === 'boolean';
  const gpuHardwareAccelerationConfigured = hasGpuHardwareAccelerationConfigured
    ? source.gpu_hardware_acceleration_configured
    : defaultConfig.gpu_hardware_acceleration_configured;
  const gpuHardwareAccelerationEnabled = gpuHardwareAccelerationConfigured === false
    ? defaultConfig.gpu_hardware_acceleration_enabled
    : hasGpuHardwareAccelerationEnabled ? source.gpu_hardware_acceleration_enabled : defaultConfig.gpu_hardware_acceleration_enabled;

  return {
    ...defaultConfig,
    text_model_provider: textModelProvider,
    text_model_profiles: textModelProfiles,
    api_key: activeTextProfile.api_key,
    base_url: activeTextProfile.base_url,
    model_name: activeTextProfile.model_name,
    multimodal_enabled: activeTextProfile.multimodal_enabled,
    reasoning_effort: activeTextProfile.reasoning_effort,
    output_token_limit: activeTextProfile.output_token_limit,
    temperature_enabled: activeTextProfile.temperature_enabled,
    temperature: activeTextProfile.temperature,
    context_length_limit: activeTextProfile.context_length_limit,
    concurrency_limit: activeTextProfile.concurrency_limit,
    text_request_queue_limit: normalizeTextRequestQueueLimit(source.text_request_queue_limit),
    request_mode: activeTextProfile.request_mode,
    image_model: activeImageProfile,
    image_model_profiles: imageModelProfiles,
    file_parser: {
      provider: fileParser.provider || defaultConfig.file_parser.provider,
      mineru_token: fileParser.mineru_token || defaultConfig.file_parser.mineru_token,
    },
    jev_base_url: typeof source.jev_base_url === 'string' && source.jev_base_url.trim() ? source.jev_base_url.trim() : defaultConfig.jev_base_url,
    jev_model_name: typeof source.jev_model_name === 'string' && source.jev_model_name.trim() ? source.jev_model_name.trim() : defaultConfig.jev_model_name,
    jev_api_key: typeof source.jev_api_key === 'string' ? source.jev_api_key.trim() : defaultConfig.jev_api_key,
    update_channel: normalizeUpdateChannel(source.update_channel),
    gpu_hardware_acceleration_enabled: gpuHardwareAccelerationEnabled,
    gpu_hardware_acceleration_configured: gpuHardwareAccelerationConfigured === false ? true : gpuHardwareAccelerationConfigured,
    export_format: normalizeExportFormat(source.export_format),
    agent_mode_scenarios: normalizeAgentModeScenarios(source.agent_mode_scenarios),
    developer_mode: source.developer_mode === undefined ? defaultConfig.developer_mode : Boolean(source.developer_mode),
    developer_token_stats_auto_open: source.developer_token_stats_auto_open === undefined ? defaultConfig.developer_token_stats_auto_open : Boolean(source.developer_token_stats_auto_open),
    analytics_client_id: source.analytics_client_id || defaultConfig.analytics_client_id,
    analytics_created_at: source.analytics_created_at || defaultConfig.analytics_created_at,
    system_name: typeof source.system_name === 'string' && source.system_name.trim() ? source.system_name.trim() : defaultConfig.system_name,
    logo_data_url: typeof source.logo_data_url === 'string' && source.logo_data_url ? source.logo_data_url : defaultConfig.logo_data_url,
    activeProjectId: typeof source.activeProjectId === 'number' && Number.isFinite(source.activeProjectId)
      ? source.activeProjectId
      : null,
  };
}

export function withAnalyticsIdentity(config: any): any {
  if (config.analytics_client_id && config.analytics_created_at) {
    return config;
  }

  return {
    ...config,
    analytics_client_id: config.analytics_client_id || createAnalyticsClientId(),
    analytics_created_at: config.analytics_created_at || createAnalyticsCreatedAt(),
  };
}

export { defaultConfig, defaultExportFormat, DEFAULT_JEV_BASE_URL, DEFAULT_JEV_MODEL_NAME };
