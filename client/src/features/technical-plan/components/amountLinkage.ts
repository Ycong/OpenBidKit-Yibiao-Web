import type { BidTemplateFieldDefinition } from '../../../shared/api/technical-plan';

const TOTAL_AMOUNT_PATTERN = /投标总价|投标报价|总报价|报价合计|合计金额/;
const UPPERCASE_PATTERN = /大写/;

export interface TotalAmountLink {
  sourceId: string;
  targetId: string;
  sourceName: string;
  targetName: string;
}

/**
 * 在模板字段中保守识别唯一的“总价小写 → 总价大写”联动对。
 * 只有同时存在唯一小写金额字段与唯一大写字段、且字段名明确指向总价/报价合计时才联动，避免误改普通金额。
 */
export function findTotalAmountLink(fields: BidTemplateFieldDefinition[]): TotalAmountLink | null {
  const candidates = fields.filter((field) => !field.signature && field.kind !== 'attachment' && field.kind !== 'table');
  const lower = candidates.filter((field) => {
    const name = String(field.name || '').trim();
    return TOTAL_AMOUNT_PATTERN.test(name) && !UPPERCASE_PATTERN.test(name);
  });
  const upper = candidates.filter((field) => {
    const name = String(field.name || '').trim();
    return UPPERCASE_PATTERN.test(name) && (TOTAL_AMOUNT_PATTERN.test(name) || /总价/.test(name));
  });
  if (lower.length !== 1 || upper.length !== 1 || lower[0].id === upper[0].id) return null;
  return {
    sourceId: lower[0].id,
    targetId: upper[0].id,
    sourceName: String(lower[0].name || ''),
    targetName: String(upper[0].name || ''),
  };
}
