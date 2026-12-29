// 商务模板字段值/附件校验（纯函数，便于复用与单测）。
//
// 目标：在 fill-template-fields 之前先做本地确定性校验，把“空值/类型不符/选项非法/附件路径越界/
// 附件不存在/选填留空与取值同时出现”等错误直接反馈给调用方；规则表 AII 生成失败的多轮修复见
// bidTemplateRuleTables.ts 的 generateRuleTablesWithRepair，槽位分类修复见
// bidTemplateClassification.ts 的 repairBidTemplateClassification。二者复用同一份校验错误格式。
import path from 'node:path';
import type { BidTemplateFieldDefinition, BidTemplateFieldFillValue } from './bidTemplate';

export const BID_TEMPLATE_ATTACHMENT_PREFIX = 'technical-plan/bid-template/attachments/';
export const BID_TEMPLATE_ATTACHMENT_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
export const BID_TEMPLATE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const BID_TEMPLATE_ATTACHMENT_MAX_FILES = 12;
export const BID_TEMPLATE_ATTACHMENT_MAX_DIMENSION = 10000;
export const BID_TEMPLATE_TEXT_MAX_CHARS = 20000;

export interface BidTemplateEvidenceBinding {
  fieldId: string;
  library: string;
  libraryLabel?: string;
  itemId: string;
  fileId: string;
  certId?: string;
  group?: string;
  label?: string;
  name?: string;
  /** 导入后落在工作区的附件相对路径（与 field value.image 对应）。 */
  path: string;
  boundAt: string;
}

export interface BidTemplateValidationIssue {
  severity: 'blocking' | 'quality';
  fieldId?: string;
  fieldName?: string;
  message: string;
}

export interface NormalizeBidTemplateFieldValuesResult {
  values: BidTemplateFieldFillValue[];
  issues: BidTemplateValidationIssue[];
  warnings: string[];
  filledCount: number;
  blankCount: number;
}

export interface AttachmentLookupResult {
  exists: boolean;
  size?: number;
}

export type AttachmentLookup = (storedName: string, relativePath: string) => AttachmentLookupResult;

export interface ImageDimensions {
  format: 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp';
  width: number;
  height: number;
}

function isAttachmentFilename(filename: string): boolean {
  return BID_TEMPLATE_ATTACHMENT_EXTS.has(path.extname(String(filename || '')).toLowerCase());
}

/** 从图片字节头解析宽高（PNG / JPEG / GIF / BMP / WEBP）；无法识别返回 null。 */
export function readImageDimensions(buffer: Buffer): ImageDimensions | null {
  if (!buffer || buffer.length < 16) return null;
  // PNG：8 字节签名 + IHDR 块（宽高为 32 位大端）。
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width > 0 && height > 0) return { format: 'png', width, height };
    return null;
  }
  // GIF：GIF87a / GIF89a + 16 位小端宽高。
  if (buffer.length >= 10) {
    const sig = buffer.toString('ascii', 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') {
      const width = buffer.readUInt16LE(6);
      const height = buffer.readUInt16LE(8);
      if (width > 0 && height > 0) return { format: 'gif', width, height };
      return null;
    }
  }
  // BMP：BM + DIB 头宽高（高度可能为负，表示自上而下）。
  if (buffer.length >= 26 && buffer.toString('ascii', 0, 2) === 'BM') {
    const width = Math.abs(buffer.readInt32LE(18));
    const height = Math.abs(buffer.readInt32LE(22));
    if (width > 0 && height > 0) return { format: 'bmp', width, height };
    return null;
  }
  // JPEG：SOF0..SOF15（跳过 DHT/JPG/DAC 与 RSTn）。
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) break;
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        if (width > 0 && height > 0) return { format: 'jpeg', width, height };
        return null;
      }
      offset += 2 + length;
    }
    return null;
  }
  // WEBP：RIFF + WEBP，按 VP8X / VP8 / VP8L 三种块解析。
  if (buffer.length >= 30 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
      if (width > 0 && height > 0) return { format: 'webp', width, height };
      return null;
    }
    if (chunk === 'VP8 ') {
      if (buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        if (width > 0 && height > 0) return { format: 'webp', width, height };
      }
      return null;
    }
    if (chunk === 'VP8L' && buffer[20] === 0x2f) {
      const b0 = buffer[21];
      const b1 = buffer[22];
      const b2 = buffer[23];
      const b3 = buffer[24];
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      if (width > 0 && height > 0) return { format: 'webp', width, height };
    }
    return null;
  }
  return null;
}

/**
 * 校验待上传/导入的附件图片：扩展名白名单、非空、大小上限、真实图片头与像素尺寸上限。
 * 失败抛出具象错误（路由层 400 返回）。
 */
export function validateBidTemplateAttachmentImage(filename: string, buffer: Buffer): ImageDimensions {
  const original = path.basename(String(filename || '').trim());
  const ext = path.extname(original).toLowerCase();
  if (!original || !BID_TEMPLATE_ATTACHMENT_EXTS.has(ext)) {
    throw new Error('仅支持上传图片作为商务模板附件（PNG / JPG / JPEG / GIF / WEBP / BMP）。');
  }
  if (!buffer || !buffer.length) throw new Error('上传的图片内容为空。');
  if (buffer.length > BID_TEMPLATE_ATTACHMENT_MAX_BYTES) {
    throw new Error(`附件图片过大（${(buffer.length / 1024 / 1024).toFixed(1)} MB），单张不能超过 ${BID_TEMPLATE_ATTACHMENT_MAX_BYTES / 1024 / 1024} MB。`);
  }
  const dimensions = readImageDimensions(buffer);
  if (!dimensions) {
    throw new Error(`文件《${original}》不是有效的图片文件，或图片格式与扩展名不符（支持 PNG / JPG / JPEG / GIF / WEBP / BMP）。`);
  }
  if (dimensions.width > BID_TEMPLATE_ATTACHMENT_MAX_DIMENSION || dimensions.height > BID_TEMPLATE_ATTACHMENT_MAX_DIMENSION) {
    throw new Error(`附件图片尺寸过大（${dimensions.width}×${dimensions.height}），单边不能超过 ${BID_TEMPLATE_ATTACHMENT_MAX_DIMENSION} 像素，请压缩后重试。`);
  }
  return dimensions;
}

function issue(severity: BidTemplateValidationIssue['severity'], field: BidTemplateFieldDefinition, message: string): BidTemplateValidationIssue {
  return { severity, fieldId: String(field.id || ''), fieldName: field.name, message: `字段「${field.name || field.id}」${message}` };
}

function fieldKind(field: BidTemplateFieldDefinition): 'text' | 'choice' | 'select' | 'attachment' | 'table' {
  const kind = String(field.kind || 'text');
  if (kind === 'choice' || kind === 'select' || kind === 'attachment' || kind === 'table') return kind;
  return 'text';
}

/**
 * 校验并规范化 fill-template-fields 的 values 项（五选一：value / selected / option / image / blank）。
 * 仅阻止（blocking）问题抛错，质量问题以 warnings 返回；未知 id、规则表字段/整表字段误入 values 一律阻止。
 */
export function normalizeBidTemplateFieldValues(
  fields: BidTemplateFieldDefinition[],
  rawValues: unknown[],
  lookupAttachment?: AttachmentLookup,
): NormalizeBidTemplateFieldValuesResult {
  const issues: BidTemplateValidationIssue[] = [];
  const values: BidTemplateFieldFillValue[] = [];
  const byId = new Map(fields.map((field) => [String(field.id || ''), field]));
  const seen = new Set<string>();
  let blankCount = 0;
  const items = (Array.isArray(rawValues) ? rawValues : [])
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item));

  for (const item of items) {
    const id = String(item.id || '').trim();
    const field = byId.get(id);
    if (!field) {
      issues.push({ severity: 'blocking', fieldId: id, message: `模板字段不存在：${id || '（空 id）'}` });
      continue;
    }
    if (seen.has(id)) {
      issues.push(issue('blocking', field, '重复提交，同一字段只能出现一次。'));
      continue;
    }
    seen.add(id);
    const kind = fieldKind(field);
    if (kind === 'table') {
      issues.push(issue('blocking', field, '是整表字段，只能通过规则表（rule_tables）回填，不能写入普通字段值。'));
      continue;
    }

    const hasBlank = item.blank === true;
    const hasValue = item.value !== undefined && item.value !== null;
    const hasSelected = item.selected !== undefined && item.selected !== null;
    const hasOption = item.option !== undefined && item.option !== null;
    const hasImage = item.image !== undefined && item.image !== null;
    const provided = [hasBlank, hasValue, hasSelected, hasOption, hasImage].filter(Boolean).length;
    if (provided !== 1) {
      issues.push(issue('blocking', field, '必须且只能填写 value / selected / option / image / blank 之一。'));
      continue;
    }

    if (hasBlank) {
      // 选填留空：仅清空占位与底色，保留内容控件；规则字段由规则表处理，不在这里留空。
      if (String(field.fill_by || '') === 'rule') {
        issues.push(issue('blocking', field, '是规则表字段，请通过规则表留空/填写，不能用 blank 清空。'));
        continue;
      }
      values.push({ id, blank: true });
      blankCount += 1;
      continue;
    }

    if (kind === 'choice') {
      if (!hasSelected || !Array.isArray(item.selected)) {
        issues.push(issue('blocking', field, '是勾选项，只能使用 selected 数组或 blank。'));
        continue;
      }
      const selected = [...new Set(item.selected.map((entry) => String(entry ?? '').trim()).filter(Boolean))];
      if (!selected.length) {
        issues.push(issue('blocking', field, '是勾选项，selected 不能为空。'));
        continue;
      }
      const options = Array.isArray(field.options) ? field.options.map((entry) => String(entry)) : [];
      if (options.length) {
        const invalid = selected.filter((entry) => !options.includes(entry));
        if (invalid.length) {
          issues.push(issue('blocking', field, `的选项不在模板可选值中：${invalid.join('、')}；可选：${options.join('、')}。`));
          continue;
        }
      }
      values.push({ id, selected });
      continue;
    }

    if (kind === 'select') {
      if (!hasOption) {
        issues.push(issue('blocking', field, '是择一字段，只能使用 option 或 blank。'));
        continue;
      }
      const option = String(item.option ?? '').trim();
      if (!option) {
        issues.push(issue('blocking', field, '的 option 不能为空。'));
        continue;
      }
      const options = Array.isArray(field.options) ? field.options.map((entry) => String(entry)) : [];
      if (options.length && !options.includes(option)) {
        issues.push(issue('blocking', field, `的选项不在模板可选值中：${option}；可选：${options.join('、')}。`));
        continue;
      }
      values.push({ id, option });
      continue;
    }

    if (kind === 'attachment') {
      if (!hasImage) {
        issues.push(issue('blocking', field, '是附件字段，只能使用 image 或 blank。'));
        continue;
      }
      const image = String(item.image ?? '').trim();
      if (!image.startsWith(BID_TEMPLATE_ATTACHMENT_PREFIX)) {
        issues.push(issue('blocking', field, `的附件路径必须位于工作区 ${BID_TEMPLATE_ATTACHMENT_PREFIX} 下。`));
        continue;
      }
      const storedName = image.slice(BID_TEMPLATE_ATTACHMENT_PREFIX.length);
      if (!storedName || storedName !== path.posix.basename(storedName) || storedName.includes('..') || storedName.includes('\\')) {
        issues.push(issue('blocking', field, '的附件文件名不合法（不允许子目录或路径穿越）。'));
        continue;
      }
      if (!isAttachmentFilename(storedName)) {
        issues.push(issue('blocking', field, '的附件不是支持的图片格式（PNG / JPG / JPEG / GIF / WEBP / BMP）。'));
        continue;
      }
      if (lookupAttachment) {
        const found = lookupAttachment(storedName, image);
        if (!found.exists) {
          issues.push(issue('blocking', field, '的附件图片不存在，请重新上传或从资信库选图。'));
          continue;
        }
        if (found.size !== undefined && found.size > BID_TEMPLATE_ATTACHMENT_MAX_BYTES) {
          issues.push(issue('blocking', field, `的附件图片超过 ${BID_TEMPLATE_ATTACHMENT_MAX_BYTES / 1024 / 1024} MB 上限，请压缩后重新上传。`));
          continue;
        }
      }
      values.push({ id, image });
      continue;
    }

    // 文字字段（含 manual / signature / rule 文本字段）。
    if (!hasValue) {
      issues.push(issue('blocking', field, '是文字字段，只能使用 value 或 blank。'));
      continue;
    }
    const value = String(item.value ?? '').trim();
    if (!value) {
      issues.push(issue('blocking', field, '的 value 不能为空（如确需留空请使用 blank）。'));
      continue;
    }
    if (value.length > BID_TEMPLATE_TEXT_MAX_CHARS) {
      issues.push(issue('quality', field, `的取值超过 ${BID_TEMPLATE_TEXT_MAX_CHARS} 字，请确认是否需要精简。`));
    }
    values.push({ id, value });
  }

  const warnings = issues.filter((entry) => entry.severity === 'quality').map((entry) => entry.message);
  return { values, issues, warnings, filledCount: values.length, blankCount };
}

/** blocking 问题拼成异常消息；没有 blocking 问题返回空字符串。 */
export function formatBidTemplateValidationErrors(issues: BidTemplateValidationIssue[]): string {
  const blocking = issues.filter((entry) => entry.severity === 'blocking');
  if (!blocking.length) return '';
  const shown = blocking.slice(0, 30).map((entry) => `- ${entry.message}`);
  const more = blocking.length > shown.length ? `\n- 另有 ${blocking.length - shown.length} 个问题未列出。` : '';
  return `模板字段值校验未通过：\n${shown.join('\n')}${more}`;
}

/**
 * 清理失效的资信库证据绑定：字段已不再是该图片（改传其他图片、清空或留空）时移除绑定，
 * 避免界面上显示“已绑定证据”但 Word 中实际是另一张图。
 */
export function reconcileEvidenceBindings(
  bindings: BidTemplateEvidenceBinding[],
  savedValues: Array<Record<string, unknown>>,
): BidTemplateEvidenceBinding[] {
  const imageByField = new Map<string, string>();
  for (const item of savedValues || []) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (item.blank === true) imageByField.set(id, '');
    else if (item.image !== undefined && item.image !== null) imageByField.set(id, String(item.image).trim());
    else imageByField.set(id, '');
  }
  return (Array.isArray(bindings) ? bindings : []).filter((binding) => binding && binding.fieldId
    && imageByField.get(binding.fieldId) === binding.path);
}

/** 文件存储日前缀（`<时间戳>-<随机8位>-原名`）去掉后的展示名。 */
export function displayAttachmentName(storedName: string): string {
  const base = path.posix.basename(String(storedName || ''));
  return base.replace(/^\d+-[0-9a-f]{8}-/, '');
}
