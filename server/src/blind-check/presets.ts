// 暗标合规检查的格式预设（Web 版，移植自桌面 client/electron/services/blindCheckPresets.cjs）。
// 内置预设只读；用户预设以内置预设为底稿创建后修改。字段沿用 C# 检查引擎的档案结构。
import type { BlindCheckPreset, BlindCheckProfile } from './types';

export const DEFAULT_PRESET_ID = 'builtin-general';

export const DEFAULT_PROFILE: BlindCheckProfile = {
  page: {
    paper: 'A4',
    margin_top_cm: 2.5,
    margin_bottom_cm: 2.5,
    margin_left_cm: 2.5,
    margin_right_cm: 2.5,
    check_orientation: true,
    forbid_columns: true,
    check_sections: false,
  },
  body: {
    font_cn: '宋体',
    font_en: null,
    size_pt: 14,
    line_rule: 'exact',
    line_pt: 25,
    line_multiple: null,
    space_before_pt: 0,
    space_after_pt: 0,
    first_line_indent_chars: 2,
    alignment: null,
    allow_bold: false,
    allow_italic: false,
    allow_underline: false,
    allow_color: false,
    allow_highlight: false,
    allow_char_spacing: true,
    allow_font_scaling: true,
    check_latin_size: true,
    tolerance_pt: 0.5,
    tolerance_line_pt: 0.5,
    tolerance_indent_chars: 0.1,
    tolerance_margin_cm: 0.02,
    check_snap_to_grid: false,
    check_vert_align: false,
  },
  headings: {
    1: { font_cn: null, size_pt: 16, bold: true },
    2: { font_cn: null, size_pt: 14, bold: false },
    3: { font_cn: null, size_pt: 14, bold: false },
    4: { font_cn: null, size_pt: 14, bold: false },
  },
  table: {
    check_font: true,
    font_cn: '宋体',
    check_size: true,
    size_pt: 10.5,
    check_first_line_indent: true,
    first_line_indent_chars: 0,
    allow_bold: null,
    check_tblStyle: true,
    check_shading: true,
    check_nested: true,
    alignment: null,
    check_merge: false,
  },
  structure: {
    check_empty_paragraphs: true,
    check_revisions: true,
    check_comments: true,
    check_hidden_text: true,
    check_header_footer: true,
    forbid_header_content: true,
    forbid_footer_content: true,
    page_number: 'forbid',
    heading_numbering: null,
    check_toc_present: 'hint',
    check_textbox: true,
    check_hyperlink: true,
    check_field_codes: true,
    check_bookmarks: false,
    skip_cover: true,
  },
  text: {
    check_english_punct: true,
    check_spaces: true,
    space_rules: {
      strip_leading_trailing: true,
      remove_between_cjk: true,
      forbid_fullwidth_space: false,
    },
    check_tabs: true,
    check_manual_linebreak: true,
    check_irregular: true,
    check_halfwidth_brackets: false,
    check_fullwidth_digits: false,
    check_fullwidth_letters: false,
  },
  privacy: {
    enable_builtin: true,
    keywords: [],
    regex: [],
    whitelist: [],
    ignore_orgs: [],
    check_company_suffix: true,
    check_phone: true,
    check_id_card: true,
    check_email: true,
    check_url: true,
    check_credit_code: true,
    check_bank_account: true,
    check_placeholder: true,
    check_toc: true,
  },
  props: {
    check_author: true,
    check_last_modified_by: true,
    check_company: true,
    check_template: true,
    check_custom_props: true,
  },
  consistency: {
    check_heading_format: true,
    check_heading_numbering: true,
    check_heading_level_jump: true,
    check_heading_content: true,
    heading_max_chars: 60,
    check_body_format: true,
    check_mixed_fonts: true,
  },
  image: {
    check_color: false,
    check_vector: true,
    check_metadata: true,
  },
  rules: {},
};

const BUILTIN_PRESETS: Array<{ id: string; name: string; description: string; profile: Record<string, unknown> }> = [
  {
    id: 'builtin-general',
    name: '通用',
    description: 'A4，正文宋体四号、固定行距 25 磅、首行缩进 2 字符，表格宋体五号，页边距四边 2.5 cm。',
    profile: {},
  },
  {
    id: 'builtin-neimenggu',
    name: '内蒙古（参考）',
    description: '正文宋体四号、固定行距 28 磅，表格宋体五号，一级标题宋体三号加粗，页边距四边 2.0 cm。',
    profile: {
      page: { margin_top_cm: 2, margin_bottom_cm: 2, margin_left_cm: 2, margin_right_cm: 2 },
      body: { line_pt: 28 },
      text: { check_english_punct: false, check_spaces: false },
    },
  },
  {
    id: 'builtin-hebei',
    name: '河北（参考）',
    description: '正文宋体四号、固定行距 30 磅，表格宋体四号，标题均为四号，页边距上 2.5 下 2.0 左 2.0 右 2.0 cm。',
    profile: {
      page: { margin_top_cm: 2.5, margin_bottom_cm: 2, margin_left_cm: 2, margin_right_cm: 2 },
      body: { line_pt: 30 },
      headings: { 1: { size_pt: 14, bold: true } },
      table: { size_pt: 14 },
    },
  },
  {
    id: 'builtin-sichuan',
    name: '四川（参考）',
    description: '正文宋体四号、固定行距 28 磅，表格宋体四号，一级标题三号不加粗，页边距四边 2.5 cm。',
    profile: {
      body: { line_pt: 28 },
      headings: { 1: { size_pt: 16, bold: false } },
      table: { size_pt: 14 },
    },
  },
];

export const RULE_IDS = new Set([
  'privacy.keyword', 'struct.doc_props', 'text.hidden', 'struct.hyperlink', 'struct.field',
  'struct.revision', 'struct.comment', 'struct.header_footer', 'struct.empty_paragraph', 'struct.page_number_text', 'struct.toc', 'struct.heading_number', 'struct.textbox',
  'page.paper_size', 'page.orientation', 'page.margins', 'page.columns',
  'para.alignment', 'para.line_spacing', 'para.first_line_indent', 'para.space_before_after', 'para.page_break_before',
  'font.chinese', 'font.western', 'font.size', 'font.bold', 'font.italic', 'font.underline', 'font.color', 'font.highlight', 'font.effects', 'font.char_spacing', 'font.scaling',
  'text.english_punct', 'text.spaces', 'text.linebreak', 'text.tabs', 'text.irregular',
  'table.font', 'table.size', 'table.indent', 'table.style', 'table.shading', 'table.nested',
  'page.sections', 'para.snap_to_grid', 'font.script', 'table.alignment', 'table.merge', 'struct.bookmark',
  'text.halfwidth_punct', 'text.fullwidth_digit', 'text.fullwidth_latin',
  'consistency.heading_format', 'consistency.heading_numbering', 'consistency.heading_level_jump',
  'consistency.heading_content', 'consistency.body_format', 'consistency.mixed_fonts',
  'image.color', 'image.graphic_color', 'image.vector', 'image.meta', 'page.background',
]);

/** 自动修复可处理的规则，顺序与桌面版一致。 */
export const FIX_RULE_IDS = [
  'struct.doc_props', 'struct.comment', 'struct.revision', 'text.hidden', 'struct.hyperlink', 'struct.field', 'struct.header_footer', 'image.meta', 'struct.bookmark',
  'page.paper_size', 'page.margins', 'page.columns', 'page.background',
  'para.line_spacing', 'para.first_line_indent', 'para.space_before_after', 'para.alignment',
  'font.chinese', 'font.western', 'font.size', 'font.bold', 'font.italic', 'font.underline', 'font.color', 'font.highlight', 'font.effects', 'font.char_spacing', 'font.scaling',
  'table.font', 'table.size', 'table.indent', 'table.shading', 'image.color',
  'text.english_punct', 'text.spaces', 'text.irregular', 'text.linebreak', 'struct.empty_paragraph', 'struct.heading_number', 'struct.toc', 'para.page_break_before', 'para.snap_to_grid',
];

const NOT_DEFAULT_FIX_RULES = ['para.page_break_before', 'para.snap_to_grid', 'text.english_punct', 'text.spaces', 'page.columns'];
export const DEFAULT_FIX_RULES = FIX_RULE_IDS.filter((ruleId) => !NOT_DEFAULT_FIX_RULES.includes(ruleId));

export function normalizeFixRules(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_FIX_RULES];
  const selected = new Set(value.map(String));
  return FIX_RULE_IDS.filter((ruleId) => selected.has(ruleId));
}

const ENUMS = {
  paper: ['A4', 'A3', 'Letter'],
  line_rule: ['exact', 'atLeast', 'multiple'],
  alignment: ['left', 'center', 'right', 'both'],
  table_alignment: ['left', 'center', 'right'],
  check_toc_present: ['ignore', 'hint', 'forbid', 'require'],
  page_number: ['forbid', 'footer_only'],
  heading_numbering: ['arabic'],
  severity: ['high', 'medium', 'low'],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base: unknown, override: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
  }
  return result;
}

function readNumber(value: unknown, fallback: number | null, min: number, max: number): number | null {
  if (value === null) return null;
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function readText(value: unknown, fallback: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  return text || null;
}

function readEnum<T extends string>(value: unknown, allowed: readonly string[], fallback: T | null): T | null {
  if (value === null) return null;
  return typeof value === 'string' && allowed.includes(value) ? (value as T) : fallback;
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readOptionalBool(value: unknown, fallback: boolean | null): boolean | null {
  if (value === null) return null;
  return typeof value === 'boolean' ? value : fallback;
}

function readWords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean)));
}

/** 把用户输入规范成引擎可用的完整档案：未知字段丢弃，类型不符回退默认值，数值按合理范围收紧。 */
export function normalizeProfile(input: unknown): BlindCheckProfile {
  const defaults = DEFAULT_PROFILE;
  const source = deepMerge(defaults, isPlainObject(input) ? input : {}) as Record<string, unknown>;
  const pageSource = (source.page || {}) as Record<string, unknown>;
  const bodySource = (source.body || {}) as Record<string, unknown>;
  const tableSource = (source.table || {}) as Record<string, unknown>;
  const structureSource = (source.structure || {}) as Record<string, unknown>;
  const textSource = (source.text || {}) as Record<string, unknown>;
  const privacySource = (source.privacy || {}) as Record<string, unknown>;
  const propsSource = (source.props || {}) as Record<string, unknown>;
  const consistencySource = (source.consistency || {}) as Record<string, unknown>;
  const imageSource = (source.image || {}) as Record<string, unknown>;

  const page = {
    paper: readEnum(pageSource.paper, ENUMS.paper, defaults.page.paper),
    margin_top_cm: readNumber(pageSource.margin_top_cm, defaults.page.margin_top_cm, 0, 10),
    margin_bottom_cm: readNumber(pageSource.margin_bottom_cm, defaults.page.margin_bottom_cm, 0, 10),
    margin_left_cm: readNumber(pageSource.margin_left_cm, defaults.page.margin_left_cm, 0, 10),
    margin_right_cm: readNumber(pageSource.margin_right_cm, defaults.page.margin_right_cm, 0, 10),
    check_orientation: readBool(pageSource.check_orientation, defaults.page.check_orientation),
    forbid_columns: readBool(pageSource.forbid_columns, defaults.page.forbid_columns),
    check_sections: readBool(pageSource.check_sections, defaults.page.check_sections),
  };

  const body = {
    font_cn: readText(bodySource.font_cn, defaults.body.font_cn),
    font_en: readText(bodySource.font_en, defaults.body.font_en),
    size_pt: readNumber(bodySource.size_pt, defaults.body.size_pt, 5, 72),
    line_rule: readEnum(bodySource.line_rule, ENUMS.line_rule, defaults.body.line_rule) || defaults.body.line_rule,
    line_pt: readNumber(bodySource.line_pt, defaults.body.line_pt, 1, 200),
    line_multiple: readNumber(bodySource.line_multiple, defaults.body.line_multiple, 0.5, 5),
    space_before_pt: readNumber(bodySource.space_before_pt, defaults.body.space_before_pt, 0, 200),
    space_after_pt: readNumber(bodySource.space_after_pt, defaults.body.space_after_pt, 0, 200),
    first_line_indent_chars: readNumber(bodySource.first_line_indent_chars, defaults.body.first_line_indent_chars, 0, 10),
    alignment: readEnum(bodySource.alignment, ENUMS.alignment, defaults.body.alignment),
    allow_bold: readOptionalBool(bodySource.allow_bold, defaults.body.allow_bold),
    allow_italic: readOptionalBool(bodySource.allow_italic, defaults.body.allow_italic),
    allow_underline: readOptionalBool(bodySource.allow_underline, defaults.body.allow_underline),
    allow_color: readOptionalBool(bodySource.allow_color, defaults.body.allow_color),
    allow_highlight: readOptionalBool(bodySource.allow_highlight, defaults.body.allow_highlight),
    allow_char_spacing: readBool(bodySource.allow_char_spacing, defaults.body.allow_char_spacing),
    allow_font_scaling: readBool(bodySource.allow_font_scaling, defaults.body.allow_font_scaling),
    check_latin_size: readBool(bodySource.check_latin_size, defaults.body.check_latin_size),
    tolerance_pt: readNumber(bodySource.tolerance_pt, defaults.body.tolerance_pt, 0, 5) ?? defaults.body.tolerance_pt,
    tolerance_line_pt: readNumber(bodySource.tolerance_line_pt, defaults.body.tolerance_line_pt, 0, 10) ?? defaults.body.tolerance_line_pt,
    tolerance_indent_chars: readNumber(bodySource.tolerance_indent_chars, defaults.body.tolerance_indent_chars, 0, 2) ?? defaults.body.tolerance_indent_chars,
    tolerance_margin_cm: readNumber(bodySource.tolerance_margin_cm, defaults.body.tolerance_margin_cm, 0, 1) ?? defaults.body.tolerance_margin_cm,
    check_snap_to_grid: readBool(bodySource.check_snap_to_grid, defaults.body.check_snap_to_grid),
    check_vert_align: readBool(bodySource.check_vert_align, defaults.body.check_vert_align),
  };

  const headings = {} as BlindCheckProfile['headings'];
  for (const level of ['1', '2', '3', '4'] as const) {
    const headingSource = ((source.headings as Record<string, unknown> | undefined)?.[level] || {}) as Record<string, unknown>;
    const headingDefaults = defaults.headings[level];
    headings[level] = {
      font_cn: readText(headingSource.font_cn, headingDefaults.font_cn),
      size_pt: readNumber(headingSource.size_pt, headingDefaults.size_pt, 5, 72),
      bold: readOptionalBool(headingSource.bold, headingDefaults.bold),
    };
  }

  const table = {
    check_font: readBool(tableSource.check_font, defaults.table.check_font),
    font_cn: readText(tableSource.font_cn, defaults.table.font_cn),
    check_size: readBool(tableSource.check_size, defaults.table.check_size),
    size_pt: readNumber(tableSource.size_pt, defaults.table.size_pt, 5, 72),
    check_first_line_indent: readBool(tableSource.check_first_line_indent, defaults.table.check_first_line_indent),
    first_line_indent_chars: readNumber(tableSource.first_line_indent_chars, defaults.table.first_line_indent_chars, 0, 10),
    allow_bold: readOptionalBool(tableSource.allow_bold, defaults.table.allow_bold),
    check_tblStyle: readBool(tableSource.check_tblStyle, defaults.table.check_tblStyle),
    check_shading: readBool(tableSource.check_shading, defaults.table.check_shading),
    check_nested: readBool(tableSource.check_nested, defaults.table.check_nested),
    alignment: readEnum(tableSource.alignment, ENUMS.table_alignment, defaults.table.alignment),
    check_merge: readBool(tableSource.check_merge, defaults.table.check_merge),
  };

  const structure = {
    check_empty_paragraphs: readOptionalBool(structureSource.check_empty_paragraphs, defaults.structure.check_empty_paragraphs),
    check_revisions: readBool(structureSource.check_revisions, defaults.structure.check_revisions),
    check_comments: readBool(structureSource.check_comments, defaults.structure.check_comments),
    check_hidden_text: readBool(structureSource.check_hidden_text, defaults.structure.check_hidden_text),
    check_header_footer: readBool(structureSource.check_header_footer, defaults.structure.check_header_footer),
    forbid_header_content: readOptionalBool(structureSource.forbid_header_content, defaults.structure.forbid_header_content),
    forbid_footer_content: readOptionalBool(structureSource.forbid_footer_content, defaults.structure.forbid_footer_content),
    page_number: readEnum(structureSource.page_number, ENUMS.page_number, defaults.structure.page_number),
    heading_numbering: readEnum(structureSource.heading_numbering, ENUMS.heading_numbering, defaults.structure.heading_numbering),
    check_toc_present: readEnum(structureSource.check_toc_present === 'warn' ? 'hint' : structureSource.check_toc_present, ENUMS.check_toc_present, defaults.structure.check_toc_present) || defaults.structure.check_toc_present,
    check_textbox: readBool(structureSource.check_textbox, defaults.structure.check_textbox),
    check_hyperlink: readBool(structureSource.check_hyperlink, defaults.structure.check_hyperlink),
    check_field_codes: readBool(structureSource.check_field_codes, defaults.structure.check_field_codes),
    check_bookmarks: readBool(structureSource.check_bookmarks, defaults.structure.check_bookmarks),
    skip_cover: readBool(structureSource.skip_cover, defaults.structure.skip_cover),
  };

  const text = {
    check_english_punct: readBool(textSource.check_english_punct, defaults.text.check_english_punct),
    check_spaces: readBool(textSource.check_spaces, defaults.text.check_spaces),
    space_rules: {
      strip_leading_trailing: readBool((textSource.space_rules as Record<string, unknown> | undefined)?.strip_leading_trailing, defaults.text.space_rules.strip_leading_trailing),
      remove_between_cjk: readBool((textSource.space_rules as Record<string, unknown> | undefined)?.remove_between_cjk, defaults.text.space_rules.remove_between_cjk),
      forbid_fullwidth_space: readBool((textSource.space_rules as Record<string, unknown> | undefined)?.forbid_fullwidth_space, defaults.text.space_rules.forbid_fullwidth_space),
    },
    check_tabs: readBool(textSource.check_tabs, defaults.text.check_tabs),
    check_manual_linebreak: readBool(textSource.check_manual_linebreak, defaults.text.check_manual_linebreak),
    check_irregular: readBool(textSource.check_irregular, defaults.text.check_irregular),
    check_halfwidth_brackets: readBool(textSource.check_halfwidth_brackets, defaults.text.check_halfwidth_brackets),
    check_fullwidth_digits: readBool(textSource.check_fullwidth_digits, defaults.text.check_fullwidth_digits),
    check_fullwidth_letters: readBool(textSource.check_fullwidth_letters, defaults.text.check_fullwidth_letters),
  };

  const privacy = {
    enable_builtin: readBool(privacySource.enable_builtin, defaults.privacy.enable_builtin),
    keywords: readWords(privacySource.keywords),
    regex: readWords(privacySource.regex),
    whitelist: readWords(privacySource.whitelist),
    ignore_orgs: readWords(privacySource.ignore_orgs),
    check_company_suffix: readBool(privacySource.check_company_suffix, defaults.privacy.check_company_suffix),
    check_phone: readBool(privacySource.check_phone, defaults.privacy.check_phone),
    check_id_card: readBool(privacySource.check_id_card, defaults.privacy.check_id_card),
    check_email: readBool(privacySource.check_email, defaults.privacy.check_email),
    check_url: readBool(privacySource.check_url, defaults.privacy.check_url),
    check_credit_code: readBool(privacySource.check_credit_code, defaults.privacy.check_credit_code),
    check_bank_account: readBool(privacySource.check_bank_account, defaults.privacy.check_bank_account),
    check_placeholder: readBool(privacySource.check_placeholder, defaults.privacy.check_placeholder),
    check_toc: readBool(privacySource.check_toc, defaults.privacy.check_toc),
  };

  const props = {
    check_author: readBool(propsSource.check_author, defaults.props.check_author),
    check_last_modified_by: readBool(propsSource.check_last_modified_by, defaults.props.check_last_modified_by),
    check_company: readBool(propsSource.check_company, defaults.props.check_company),
    check_template: readBool(propsSource.check_template, defaults.props.check_template),
    check_custom_props: readBool(propsSource.check_custom_props, defaults.props.check_custom_props),
  };

  const consistency = {
    check_heading_format: readBool(consistencySource.check_heading_format, defaults.consistency.check_heading_format),
    check_heading_numbering: readBool(consistencySource.check_heading_numbering, defaults.consistency.check_heading_numbering),
    check_heading_level_jump: readBool(consistencySource.check_heading_level_jump, defaults.consistency.check_heading_level_jump),
    check_heading_content: readBool(consistencySource.check_heading_content, defaults.consistency.check_heading_content),
    heading_max_chars: readNumber(consistencySource.heading_max_chars, defaults.consistency.heading_max_chars, 10, 500) ?? defaults.consistency.heading_max_chars,
    check_body_format: readBool(consistencySource.check_body_format, defaults.consistency.check_body_format),
    check_mixed_fonts: readBool(consistencySource.check_mixed_fonts, defaults.consistency.check_mixed_fonts),
  };

  const image = {
    check_color: readBool(imageSource.check_color, defaults.image.check_color),
    check_vector: readBool(imageSource.check_vector, defaults.image.check_vector),
    check_metadata: readBool(imageSource.check_metadata, defaults.image.check_metadata),
  };

  const rules: BlindCheckProfile['rules'] = {};
  for (const [ruleId, value] of Object.entries(isPlainObject(source.rules) ? source.rules : {})) {
    if (!RULE_IDS.has(ruleId) || !isPlainObject(value)) continue;
    const rule: { enabled?: boolean; severity?: 'high' | 'medium' | 'low' } = {};
    if (typeof value.enabled === 'boolean') rule.enabled = value.enabled;
    if (typeof value.severity === 'string' && ENUMS.severity.includes(value.severity)) {
      rule.severity = value.severity as 'high' | 'medium' | 'low';
    }
    if (Object.keys(rule).length) rules[ruleId] = rule;
  }

  return { page, body, headings, table, structure, text, privacy, props, consistency, image, rules };
}

export function listBuiltinPresets(): BlindCheckPreset[] {
  return BUILTIN_PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    description: preset.description,
    builtin: true,
    profile: normalizeProfile(preset.profile),
  }));
}

export function findBuiltinPreset(presetId: string): BlindCheckPreset | null {
  return listBuiltinPresets().find((preset) => preset.id === presetId) || null;
}
