// 投标计算器核心：移植桌面 contentTools/boqPriceCalculatorTool.cjs 的纯计算逻辑。
// 金额全程用整数分 + BigInt 十进制精确计算，避免 IEEE-754 浮点误差。

const AMOUNT_DIGITS = '零壹贰叁肆伍陆柒捌玖';
const AMOUNT_PLACES = ['仟', '佰', '拾', ''];
const AMOUNT_SECTIONS = ['', '万', '亿', '万亿'];
const OTHER_ITEM_CATEGORY_ALIASES: Record<string, string> = {
  provisional_sum: 'provisional_sum',
  暂列金额: 'provisional_sum',
  professional_estimate: 'professional_estimate',
  专业工程暂估价: 'professional_estimate',
  暂估价: 'professional_estimate',
  daywork: 'daywork',
  计日工: 'daywork',
  general_contracting_service: 'general_contracting_service',
  总承包服务费: 'general_contracting_service',
};

function centsToYuanString(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const yuan = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return `${sign}${yuan}.${rem}`;
}

/** 金额字符串或整数分换算人民币中文大写（与桌面/前端 amountUppercase 同口径）。 */
export function toChineseAmount(input: unknown): string | null {
  const text = typeof input === 'number' && Number.isInteger(input)
    ? centsToYuanString(input)
    : String(input ?? '').replace(/[,，\s￥¥]/g, '').replace(/元$/, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const integer = match[1].replace(/^0+(?=\d)/, '');
  if (integer.length > 16) return null;
  const [jiao, fen] = (match[2] || '').padEnd(2, '0').split('').map(Number);
  let yuan = '';
  if (integer !== '0') {
    const groups: string[] = [];
    for (let end = integer.length; end > 0; end -= 4) {
      groups.unshift(integer.slice(Math.max(0, end - 4), end).padStart(4, '0'));
    }
    let zero = false;
    groups.forEach((group, index) => {
      if (/^0+$/.test(group)) {
        zero = yuan.length > 0;
        return;
      }
      for (let place = 0; place < 4; place += 1) {
        const digit = Number(group[place]);
        if (digit === 0) {
          if (yuan) zero = true;
          continue;
        }
        if (zero) yuan += '零';
        zero = false;
        yuan += AMOUNT_DIGITS[digit] + AMOUNT_PLACES[place];
      }
      yuan += AMOUNT_SECTIONS[groups.length - 1 - index];
    });
  }
  if (!yuan && !jiao && !fen) return '零元整';
  let result = yuan ? `${yuan}元` : '';
  if (jiao) result += `${AMOUNT_DIGITS[jiao]}角`;
  else if (yuan && fen) result += '零';
  return fen ? `${result}${AMOUNT_DIGITS[fen]}分` : `${result}整`;
}

interface DecimalValue {
  mantissa: bigint;
  scale: number;
  num: number;
}

function parseNonNegativeDecimal(raw: unknown, label: string): DecimalValue {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} 必须为非负数字，实际收到：${String(raw)}`);
  }
  const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
  const match = /^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) {
    throw new Error(`${label} 必须为有效的十进制非负数字，实际收到：${String(raw)}`);
  }
  const intPart = match[1] || '0';
  const fracPart = match[2] ?? match[3] ?? '';
  const exp = match[4] ? Number.parseInt(match[4], 10) : 0;
  const digits = (`${intPart}${fracPart}`).replace(/^0+(?=\d)/, '') || '0';
  const rawScale = fracPart.length - exp;
  if (rawScale <= 0) {
    return { mantissa: BigInt(digits) * (10n ** BigInt(-rawScale)), scale: 0, num };
  }
  return { mantissa: BigInt(digits), scale: rawScale, num };
}

function roundScaledBigInt(numerator: bigint, scale: number): number {
  if (scale <= 0) {
    return Number(numerator * (10n ** BigInt(-scale)));
  }
  const denom = 10n ** BigInt(scale);
  return Number((numerator + denom / 2n) / denom);
}

function multiplyCentsByDecimals(baseCents: number, decimals: DecimalValue[]): number {
  let numerator = BigInt(baseCents);
  let totalScale = 0;
  for (const dec of decimals) {
    numerator *= dec.mantissa;
    totalScale += dec.scale;
  }
  return roundScaledBigInt(numerator, totalScale);
}

function parseNonNegativeCents(raw: unknown, label: string): number {
  const dec = parseNonNegativeDecimal(raw, label);
  return roundScaledBigInt(dec.mantissa, dec.scale - 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function computeBoqLineItem(item: unknown, index: number, groupLabel: string): Record<string, unknown> {
  const source = isRecord(item) ? item : {};
  const label = `${groupLabel}第 ${index + 1} 项（${readText(source.code)} ${readText(source.name)}）`;
  const code = readText(source.code);
  const name = readText(source.name);
  const unit = readText(source.unit);
  if (!code || !name || !unit) {
    throw new Error(`${label} 缺少必填的 code、name 或 unit`);
  }
  const quantityDec = parseNonNegativeDecimal(source.quantity, `${label} 的 quantity`);
  const quantity = quantityDec.num;
  const unitPriceRaw = source.unit_price_yuan ?? source.unit_price;
  const unitPriceCents = parseNonNegativeCents(unitPriceRaw, `${label} 的综合单价`);
  const lineTotalCents = multiplyCentsByDecimals(unitPriceCents, [quantityDec]);

  let costBreakdown: Record<string, string> | undefined;
  if (isRecord(source.cost_breakdown)) {
    const breakdown = source.cost_breakdown;
    const laborCents = parseNonNegativeCents(breakdown.labor ?? 0, `${label} 人工费`);
    const materialCents = parseNonNegativeCents(breakdown.material ?? 0, `${label} 材料费`);
    const machineryCents = parseNonNegativeCents(breakdown.machinery ?? 0, `${label} 机械费`);
    const mgmtInput = breakdown.management_and_profit !== undefined
      ? breakdown.management_and_profit
      : Number(breakdown.management ?? 0) + Number(breakdown.profit ?? 0);
    const rawMgmtCents = parseNonNegativeCents(mgmtInput, `${label} 管理费和利润`);
    const adjustedMgmtCents = rawMgmtCents + (unitPriceCents - (laborCents + materialCents + machineryCents + rawMgmtCents));
    if (adjustedMgmtCents < 0) {
      throw new Error(
        `${label} 综合单价构成（人工+材料+机械=${centsToYuanString(laborCents + materialCents + machineryCents)}）超过综合单价 ${centsToYuanString(unitPriceCents)}，请修正 cost_breakdown`,
      );
    }
    costBreakdown = {
      labor: centsToYuanString(laborCents),
      material: centsToYuanString(materialCents),
      machinery: centsToYuanString(machineryCents),
      management_and_profit: centsToYuanString(adjustedMgmtCents),
    };
  }

  return {
    code,
    name,
    ...(source.features !== undefined ? { features: String(source.features || '') } : {}),
    unit,
    quantity,
    unit_price: centsToYuanString(unitPriceCents),
    line_total: centsToYuanString(lineTotalCents),
    line_total_cents: lineTotalCents,
    ...(costBreakdown ? { cost_breakdown: costBreakdown } : {}),
  };
}

function limitError(bidTotalCents: number, maxLimitCents: number, suggestedFactor: number, noun: string, advice: string): Error {
  const err = new Error(
    `${noun} ${centsToYuanString(bidTotalCents)} 元超出招标最高投标限价 ${centsToYuanString(maxLimitCents)} 元（超出 ${centsToYuanString(bidTotalCents - maxLimitCents)} 元）。${advice} ${suggestedFactor.toFixed(4)} 调整后重新计算。`,
  ) as Error & { code?: string; details?: Record<string, unknown> };
  err.code = 'BOQ_EXCEEDS_MAX_BID_LIMIT';
  err.details = {
    bid_total: centsToYuanString(bidTotalCents),
    max_bid_limit: centsToYuanString(maxLimitCents),
    exceed_amount: centsToYuanString(bidTotalCents - maxLimitCents),
    suggested_scale_factor: Number(suggestedFactor.toFixed(4)),
  };
  return err;
}

function parseOptionalLimit(raw: unknown): { dec: DecimalValue | null; cents: number | null } {
  if (raw === undefined || raw === null || raw === '') return { dec: null, cents: null };
  const dec = parseNonNegativeDecimal(raw, 'max_bid_limit_yuan');
  if (dec.num <= 0) throw new Error(`max_bid_limit_yuan 必须为正数或 null，实际收到：${String(raw)}`);
  return { dec, cents: roundScaledBigInt(dec.mantissa, dec.scale - 2) };
}

export interface BoqCalculationSummary {
  sub_total: string;
  sub_total_cents: number;
  unit_measure_total: string;
  unit_measure_total_cents: number;
  lump_measure_total: string;
  lump_measure_total_cents: number;
  measure_total: string;
  measure_total_cents: number;
  other_total: string;
  other_total_cents: number;
  regulatory_fee_total: string;
  regulatory_fee_total_cents: number;
  pre_tax_total: string;
  pre_tax_total_cents: number;
  tax_amount: string;
  tax_cents: number;
  bid_total: string;
  bid_total_cents: number;
  bid_total_uppercase: string;
}

export function calculateBoq(rawInput: unknown): Record<string, unknown> {
  if (!isRecord(rawInput)) throw new Error('清单计价输入必须是 JSON 对象');
  const projectName = readText(rawInput.project_name);
  if (!projectName) throw new Error('priced-boq 缺少非空的 project_name');
  const taxRateRaw = rawInput.tax_rate === undefined ? 0.09 : rawInput.tax_rate;
  const taxRate = Number(taxRateRaw);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
    throw new Error(`tax_rate 必须是 0~1 之间的小数（如 0.09），实际收到：${String(rawInput.tax_rate)}`);
  }
  const taxRateDec = parseNonNegativeDecimal(taxRateRaw, 'tax_rate');
  const { cents: maxLimitCents } = parseOptionalLimit(rawInput.max_bid_limit_yuan ?? rawInput.max_bid_limit);

  if (!Array.isArray(rawInput.sub_items) || rawInput.sub_items.length === 0) {
    throw new Error('priced-boq 的 sub_items 至少应包含 1 条分部分项工程量清单子目');
  }
  const subItems = rawInput.sub_items.map((item, idx) => computeBoqLineItem(item, idx, '分部分项清单'));
  const unitMeasureItems = (Array.isArray(rawInput.unit_measure_items) ? rawInput.unit_measure_items : [])
    .map((item, idx) => computeBoqLineItem(item, idx, '单价措施清单'));
  const lumpMeasureItems = (Array.isArray(rawInput.lump_measure_items) ? rawInput.lump_measure_items : []).map((item, idx) => {
    const source = isRecord(item) ? item : {};
    const name = readText(source.name);
    if (!name) throw new Error(`总价措施项目第 ${idx + 1} 项缺少 name`);
    let amountCents: number;
    if (source.amount_yuan !== undefined || source.amount !== undefined) {
      amountCents = parseNonNegativeCents(source.amount_yuan ?? source.amount, `总价措施“${name}”金额`);
    } else if (source.base_amount !== undefined && (source.rate !== undefined || source.rate_percent !== undefined)) {
      const baseCents = parseNonNegativeCents(source.base_amount, `总价措施“${name}”计算基数`);
      const factorDec = source.rate !== undefined
        ? parseNonNegativeDecimal(source.rate, `总价措施“${name}”费率`)
        : (() => {
          const pct = parseNonNegativeDecimal(source.rate_percent, `总价措施“${name}”费率`);
          return { ...pct, scale: pct.scale + 2 };
        })();
      amountCents = multiplyCentsByDecimals(baseCents, [factorDec]);
    } else {
      throw new Error(`总价措施“${name}”必须提供 amount_yuan（或 base_amount + rate_percent）`);
    }
    const ratePercent = source.rate_percent !== undefined
      ? (source.rate_percent === null ? null : Number(source.rate_percent))
      : (source.rate !== undefined ? Number((Number(source.rate) * 100).toFixed(4)) : undefined);
    return {
      ...(source.code ? { code: readText(source.code) } : {}),
      name,
      ...(source.calculation_basis ? { calculation_basis: readText(source.calculation_basis) } : {}),
      ...(ratePercent !== undefined ? { rate_percent: ratePercent } : {}),
      amount: centsToYuanString(amountCents),
      amount_cents: amountCents,
    };
  });
  const otherItems = (Array.isArray(rawInput.other_items) ? rawInput.other_items : []).map((item, idx) => {
    const source = isRecord(item) ? item : {};
    const rawCat = readText(source.category);
    const category = OTHER_ITEM_CATEGORY_ALIASES[rawCat];
    const name = readText(source.name);
    if (!category) {
      throw new Error(`其他项目清单第 ${idx + 1} 项 category 无效：${rawCat}（可选：provisional_sum/暂列金额、professional_estimate/专业工程暂估价、daywork/计日工、general_contracting_service/总承包服务费）`);
    }
    if (!name) throw new Error(`其他项目清单第 ${idx + 1} 项缺少 name`);
    const amountCents = parseNonNegativeCents(source.amount_yuan ?? source.amount ?? 0, `其他项目“${name}”金额`);
    return { category, name, amount: centsToYuanString(amountCents), amount_cents: amountCents };
  });
  const regulatoryFeeItems = (Array.isArray(rawInput.regulatory_fee_items) ? rawInput.regulatory_fee_items : []).map((item, idx) => {
    const source = isRecord(item) ? item : {};
    const name = readText(source.name);
    if (!name) throw new Error(`规费第 ${idx + 1} 项缺少 name`);
    let amountCents: number;
    if (source.amount_yuan !== undefined || source.amount !== undefined) {
      amountCents = parseNonNegativeCents(source.amount_yuan ?? source.amount, `规费“${name}”金额`);
    } else if (source.base_amount !== undefined && (source.rate !== undefined || source.rate_percent !== undefined)) {
      const baseCents = parseNonNegativeCents(source.base_amount, `规费“${name}”计算基数`);
      const factorDec = source.rate !== undefined
        ? parseNonNegativeDecimal(source.rate, `规费“${name}”费率`)
        : (() => {
          const pct = parseNonNegativeDecimal(source.rate_percent, `规费“${name}”费率`);
          return { ...pct, scale: pct.scale + 2 };
        })();
      amountCents = multiplyCentsByDecimals(baseCents, [factorDec]);
    } else {
      throw new Error(`规费“${name}”必须提供 amount_yuan（或 base_amount + rate_percent）`);
    }
    return { name, amount: centsToYuanString(amountCents), amount_cents: amountCents };
  });

  const sum = (rows: Array<Record<string, unknown>>, key: string): number => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const subTotalCents = sum(subItems, 'line_total_cents');
  const unitMeasureTotalCents = sum(unitMeasureItems, 'line_total_cents');
  const lumpMeasureTotalCents = sum(lumpMeasureItems, 'amount_cents');
  const measureTotalCents = unitMeasureTotalCents + lumpMeasureTotalCents;
  const otherTotalCents = sum(otherItems, 'amount_cents');
  const regulatoryFeeTotalCents = sum(regulatoryFeeItems, 'amount_cents');
  const preTaxTotalCents = subTotalCents + measureTotalCents + otherTotalCents + regulatoryFeeTotalCents;
  const taxCents = multiplyCentsByDecimals(preTaxTotalCents, [taxRateDec]);
  const bidTotalCents = preTaxTotalCents + taxCents;
  if (bidTotalCents <= 0) throw new Error('计算出的含税投标总价必须大于 0 元，请检查清单单价与工程量');
  if (maxLimitCents !== null && bidTotalCents > maxLimitCents) {
    throw limitError(bidTotalCents, maxLimitCents, ((maxLimitCents * 0.96) / bidTotalCents), '含税投标总价', '请按建议调减系数约');
  }
  const bidTotalStr = centsToYuanString(bidTotalCents);
  const bidTotalUppercase = toChineseAmount(bidTotalStr);
  if (!bidTotalUppercase) throw new Error(`无法将含税投标总价 ${bidTotalStr} 换算为人民币中文大写`);
  const summary: BoqCalculationSummary = {
    sub_total: centsToYuanString(subTotalCents),
    sub_total_cents: subTotalCents,
    unit_measure_total: centsToYuanString(unitMeasureTotalCents),
    unit_measure_total_cents: unitMeasureTotalCents,
    lump_measure_total: centsToYuanString(lumpMeasureTotalCents),
    lump_measure_total_cents: lumpMeasureTotalCents,
    measure_total: centsToYuanString(measureTotalCents),
    measure_total_cents: measureTotalCents,
    other_total: centsToYuanString(otherTotalCents),
    other_total_cents: otherTotalCents,
    regulatory_fee_total: centsToYuanString(regulatoryFeeTotalCents),
    regulatory_fee_total_cents: regulatoryFeeTotalCents,
    pre_tax_total: centsToYuanString(preTaxTotalCents),
    pre_tax_total_cents: preTaxTotalCents,
    tax_amount: centsToYuanString(taxCents),
    tax_cents: taxCents,
    bid_total: bidTotalStr,
    bid_total_cents: bidTotalCents,
    bid_total_uppercase: bidTotalUppercase,
  };
  return {
    project_name: projectName,
    tax_rate: taxRate,
    max_bid_limit_yuan: maxLimitCents === null ? null : maxLimitCents / 100,
    sub_items: subItems,
    unit_measure_items: unitMeasureItems,
    lump_measure_items: lumpMeasureItems,
    other_items: otherItems,
    regulatory_fee_items: regulatoryFeeItems,
    summary,
    updated_at: new Date().toISOString(),
  };
}

export interface PriceScheduleInput extends Record<string, unknown> {
  project_name?: unknown;
  project_code?: unknown;
  package_number?: unknown;
  max_bid_limit_yuan?: unknown;
  items?: unknown;
}

export function calculatePriceSchedule(rawInput: unknown): Record<string, unknown> {
  if (!isRecord(rawInput)) throw new Error('分项报价输入必须是 JSON 对象');
  const projectName = readText(rawInput.project_name);
  if (!projectName) throw new Error('itemized-pricing 缺少非空的 project_name');
  const { cents: maxLimitCents } = parseOptionalLimit(rawInput.max_bid_limit_yuan ?? rawInput.max_bid_limit);
  if (!Array.isArray(rawInput.items) || rawInput.items.length === 0) {
    throw new Error('itemized-pricing 的 items 至少应包含 1 条分项报价明细');
  }
  const categoryMap = new Map<string, { itemCount: number; subtotalCents: number }>();
  const items = rawInput.items.map((item, idx) => {
    const source = isRecord(item) ? item : {};
    const seq = String(source.seq ?? (idx + 1)).trim() || String(idx + 1);
    const label = `分项报价第 ${idx + 1} 项（序号 ${seq} ${readText(source.name)}）`;
    const name = readText(source.name);
    const unit = readText(source.unit);
    if (!name || !unit) throw new Error(`${label} 缺少必填的 name 或 unit`);
    const quantityDec = parseNonNegativeDecimal(source.quantity, `${label} 的 quantity`);
    const periodDec = parseNonNegativeDecimal(source.period_multiplier ?? 1, `${label} 的 period_multiplier`);
    const unitPriceCents = parseNonNegativeCents(source.unit_price_yuan ?? source.unit_price ?? 0, `${label} 的单价`);
    const lineTotalCents = multiplyCentsByDecimals(unitPriceCents, [quantityDec, periodDec]);
    const category = readText(source.category);
    if (category) {
      const prev = categoryMap.get(category) || { itemCount: 0, subtotalCents: 0 };
      categoryMap.set(category, { itemCount: prev.itemCount + 1, subtotalCents: prev.subtotalCents + lineTotalCents });
    }
    return {
      seq,
      ...(category ? { category } : {}),
      name,
      ...(source.brand !== undefined ? { brand: readText(source.brand) } : {}),
      ...(source.model !== undefined ? { model: readText(source.model) } : {}),
      ...(source.manufacturer !== undefined ? { manufacturer: readText(source.manufacturer) } : {}),
      ...(source.origin !== undefined ? { origin: readText(source.origin) } : {}),
      ...(source.product_attribute !== undefined ? { product_attribute: readText(source.product_attribute) } : {}),
      unit,
      quantity: quantityDec.num,
      period_multiplier: periodDec.num,
      unit_price: centsToYuanString(unitPriceCents),
      line_total: centsToYuanString(lineTotalCents),
      line_total_cents: lineTotalCents,
      ...(source.remark !== undefined ? { remark: readText(source.remark) } : {}),
    };
  });
  const bidTotalCents = items.reduce((total, row) => total + row.line_total_cents, 0);
  if (bidTotalCents <= 0) throw new Error('计算出的含税投标总价必须大于 0 元，请检查分项单价与采购数量');
  if (maxLimitCents !== null && bidTotalCents > maxLimitCents) {
    throw limitError(bidTotalCents, maxLimitCents, ((maxLimitCents * 0.95) / bidTotalCents), '分项报价汇总投标总价', '请按建议调减系数约');
  }
  const bidTotalStr = centsToYuanString(bidTotalCents);
  const bidTotalUppercase = toChineseAmount(bidTotalStr);
  if (!bidTotalUppercase) throw new Error(`无法将投标总价 ${bidTotalStr} 换算为人民币中文大写`);
  const categorySubtotals = [...categoryMap.entries()].map(([category, acc]) => ({
    category,
    item_count: acc.itemCount,
    subtotal: centsToYuanString(acc.subtotalCents),
    subtotal_cents: acc.subtotalCents,
  }));
  return {
    project_name: projectName,
    ...(rawInput.project_code !== undefined ? { project_code: readText(rawInput.project_code) } : {}),
    ...(rawInput.package_number !== undefined ? { package_number: readText(rawInput.package_number) } : {}),
    max_bid_limit_yuan: maxLimitCents === null ? null : maxLimitCents / 100,
    items,
    category_subtotals: categorySubtotals,
    summary: {
      item_count: items.length,
      bid_total: bidTotalStr,
      bid_total_cents: bidTotalCents,
      bid_total_uppercase: bidTotalUppercase,
    },
    updated_at: new Date().toISOString(),
  };
}

export function normalizeUploadedTotal(rawInput: unknown): Record<string, unknown> {
  if (!isRecord(rawInput)) throw new Error('总价换算输入必须是 JSON 对象');
  const totalCents = parseNonNegativeCents(rawInput.total_amount_yuan, 'total_amount_yuan');
  if (totalCents <= 0) throw new Error('total_amount_yuan 必须大于 0');
  const { cents: maxLimitCents } = parseOptionalLimit(rawInput.max_bid_limit_yuan);
  if (maxLimitCents !== null && totalCents > maxLimitCents) {
    throw limitError(totalCents, maxLimitCents, ((maxLimitCents * 0.95) / totalCents), '已上传清单投标总价', '请按建议调减系数约');
  }
  const value = centsToYuanString(totalCents);
  const uppercase = toChineseAmount(value);
  if (!uppercase) throw new Error(`无法将投标总价 ${value} 换算为人民币中文大写`);
  return {
    total_amount_yuan: value,
    total_amount_cents: totalCents,
    total_amount_uppercase: uppercase,
    max_bid_limit_yuan: maxLimitCents === null ? null : maxLimitCents / 100,
    within_limit: true,
  };
}
