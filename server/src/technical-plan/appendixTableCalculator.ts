// 工程附表核算：移植桌面 contentTools/appendixTableCalculatorTool.cjs 的纯计算逻辑。
// 支持 stage_matrix / column_sum / area_product_sum / schedule_milestones 四类。

const ALLOWED_KINDS = new Set(['stage_matrix', 'column_sum', 'area_product_sum', 'schedule_milestones']);

function formatScaledValue(scaledInt: number, factor: number, precision: number): string {
  if (precision === 0) return String(Math.round(scaledInt));
  const sign = scaledInt < 0 ? '-' : '';
  const abs = Math.abs(Math.round(scaledInt));
  const intPart = Math.floor(abs / factor);
  const decPart = String(abs % factor).padStart(precision, '0');
  return `${sign}${intPart}.${decPart}`;
}

function toScaledInt(raw: unknown, factor: number, label: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} 必须为非负数字，实际收到：${String(raw)}`);
  }
  return Math.round(num * factor);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function calculateAppendixTable(params: unknown): Record<string, unknown> {
  if (!isRecord(params)) throw new Error('工程附表输入必须是 JSON 对象');
  const tableId = String(params.table_id || '').trim();
  if (!tableId) throw new Error('appendix-table-calculator 必须提供非空的 table_id');
  const kind = String(params.kind || '').trim();
  if (!ALLOWED_KINDS.has(kind)) {
    throw new Error(`未知的附表核算类型 kind="${kind}"（可选：stage_matrix | column_sum | area_product_sum | schedule_milestones）`);
  }
  const rows = params.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`附表 ${tableId} 的 rows 必须是非空数组`);
  const defaultPrecision = kind === 'area_product_sum' ? 2 : 0;
  const precision = params.precision === undefined ? defaultPrecision : Number(params.precision);
  if (!Number.isInteger(precision) || precision < 0 || precision > 4) {
    throw new Error('precision 必须是 0~4 之间的整数');
  }
  const factor = 10 ** precision;
  let stages: string[] | undefined;
  let computedRows: Array<Record<string, unknown>> = [];
  let totalsRow: Record<string, unknown> | null = null;
  let summary: Record<string, unknown> = {};

  if (kind === 'stage_matrix') {
    const inferredStages = Array.isArray(params.stages) && params.stages.length
      ? params.stages.map((stage) => String(stage).trim()).filter(Boolean)
      : [...new Set(rows.flatMap((row) => Object.keys((isRecord(row) && (row.stage_values || row.values)) || {})))];
    if (!inferredStages.length) {
      throw new Error(`stage_matrix 附表 ${tableId} 必须提供 stages 数组或在每行 stage_values 中包含阶段键值`);
    }
    stages = inferredStages;
    const stageSumsScaled: Record<string, number> = Object.fromEntries(stages.map((stage) => [stage, 0]));
    computedRows = rows.map((row, idx) => {
      const source = isRecord(row) ? row : {};
      const sourceValues = source.stage_values || source.values || source;
      const formattedStageValues: Record<string, string> = {};
      let rowPeakScaled = 0;
      let rowSumScaled = 0;
      for (const stage of stages as string[]) {
        const scaled = toScaledInt((sourceValues as Record<string, unknown>)[stage] ?? 0, factor, `${tableId} 第 ${idx + 1} 行阶段“${stage}”`);
        stageSumsScaled[stage] += scaled;
        rowSumScaled += scaled;
        if (scaled > rowPeakScaled) rowPeakScaled = scaled;
        formattedStageValues[stage] = formatScaledValue(scaled, factor, precision);
      }
      const { stage_values: _stageValues, values: _values, ...meta } = source;
      return {
        ...meta,
        stage_values: formattedStageValues,
        row_peak: formatScaledValue(rowPeakScaled, factor, precision),
        row_sum: formatScaledValue(rowSumScaled, factor, precision),
      };
    });
    let peakStage = stages[0];
    let peakScaled = stageSumsScaled[peakStage];
    const formattedStageTotals: Record<string, string> = {};
    for (const stage of stages) {
      const val = stageSumsScaled[stage];
      formattedStageTotals[stage] = formatScaledValue(val, factor, precision);
      if (val > peakScaled) {
        peakScaled = val;
        peakStage = stage;
      }
    }
    totalsRow = { label: '合计', stage_totals: formattedStageTotals };
    summary = {
      row_count: computedRows.length,
      stage_totals: formattedStageTotals,
      peak_stage: peakStage,
      peak_total: formatScaledValue(peakScaled, factor, precision),
    };
  } else if (kind === 'column_sum') {
    const firstRow = isRecord(rows[0]) ? rows[0] : {};
    const sumColumns = Array.isArray(params.sum_columns) && params.sum_columns.length
      ? params.sum_columns.map((column) => String(column).trim()).filter(Boolean)
      : Object.keys(firstRow).filter((key) => typeof firstRow[key] === 'number');
    if (!sumColumns.length) throw new Error(`column_sum 附表 ${tableId} 需指定 sum_columns 或在行对象中包含数值列`);
    const colSumsScaled: Record<string, number> = Object.fromEntries(sumColumns.map((column) => [column, 0]));
    computedRows = rows.map((row, idx) => {
      const source = isRecord(row) ? row : {};
      const next: Record<string, unknown> = { ...source };
      for (const column of sumColumns) {
        const rawVal = source[column];
        if (rawVal === undefined || rawVal === null || rawVal === '') {
          next[column] = formatScaledValue(0, factor, precision);
          continue;
        }
        const scaled = toScaledInt(rawVal, factor, `${tableId} 第 ${idx + 1} 行列“${column}”`);
        colSumsScaled[column] += scaled;
        next[column] = formatScaledValue(scaled, factor, precision);
      }
      return next;
    });
    const formattedTotals: Record<string, string> = Object.fromEntries(
      sumColumns.map((column) => [column, formatScaledValue(colSumsScaled[column], factor, precision)]),
    );
    totalsRow = { label: '合计', ...formattedTotals };
    summary = { row_count: computedRows.length, column_totals: formattedTotals };
  } else if (kind === 'area_product_sum') {
    let totalAreaScaled = 0;
    computedRows = rows.map((row, idx) => {
      const source = isRecord(row) ? row : {};
      const hasDimensions = source.length !== undefined && source.width !== undefined
        && source.length !== null && source.width !== null && source.length !== '' && source.width !== '';
      let areaScaled: number;
      if (hasDimensions) {
        const lenNum = Number(source.length);
        const widNum = Number(source.width);
        if (!Number.isFinite(lenNum) || lenNum < 0 || !Number.isFinite(widNum) || widNum < 0) {
          throw new Error(`${tableId} 第 ${idx + 1} 行的 length/width 必须为非负数字`);
        }
        const countNum = source.count === undefined ? 1 : Number(source.count);
        if (!Number.isFinite(countNum) || countNum < 0) {
          throw new Error(`${tableId} 第 ${idx + 1} 行的 count 必须为非负数字`);
        }
        areaScaled = Math.round(lenNum * widNum * countNum * factor);
      } else {
        areaScaled = toScaledInt(source.area, factor, `${tableId} 第 ${idx + 1} 行 area`);
      }
      totalAreaScaled += areaScaled;
      return { ...source, area: formatScaledValue(areaScaled, factor, precision) };
    });
    const totalAreaStr = formatScaledValue(totalAreaScaled, factor, precision);
    totalsRow = { label: '合计', total_area: totalAreaStr };
    summary = { row_count: computedRows.length, total_area: totalAreaStr };
  } else if (kind === 'schedule_milestones') {
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = 0;
    computedRows = rows.map((row, idx) => {
      const source = isRecord(row) ? row : {};
      const name = String(source.name || source.task || '').trim();
      if (!name) throw new Error(`${tableId} 第 ${idx + 1} 条工序缺少 name`);
      const startDay = Number(source.start_day ?? 1);
      const endDay = source.end_day !== undefined
        ? Number(source.end_day)
        : startDay + Number(source.duration_days ?? 1) - 1;
      if (!Number.isFinite(startDay) || !Number.isFinite(endDay) || startDay < 1 || endDay < startDay) {
        throw new Error(`${tableId} 工序“${name}”起止天数无效（start_day=${String(source.start_day)}, end_day=${endDay}）`);
      }
      const durationDays = endDay - startDay + 1;
      if (startDay < minStart) minStart = startDay;
      if (endDay > maxEnd) maxEnd = endDay;
      return { ...source, name, start_day: startDay, end_day: endDay, duration_days: durationDays };
    });
    const totalDurationDays = computedRows.length ? maxEnd - minStart + 1 : 0;
    if (params.expected_total_days !== undefined && params.expected_total_days !== null) {
      const expected = Number(params.expected_total_days);
      if (Number.isFinite(expected) && expected > 0 && totalDurationDays > expected) {
        throw new Error(`进度计划 ${tableId} 计算总跨度 ${totalDurationDays} 日历天超出项目规定总工期 ${expected} 日历天，请调整工序搭接关系`);
      }
    }
    totalsRow = { label: '总工期跨度', start_day: minStart, end_day: maxEnd, total_duration_days: totalDurationDays };
    summary = { milestone_count: computedRows.length, start_day: minStart, end_day: maxEnd, total_duration_days: totalDurationDays };
  }

  return {
    table_id: tableId,
    ...(params.section_id ? { section_id: String(params.section_id) } : {}),
    ...(params.title ? { title: String(params.title) } : {}),
    kind,
    precision,
    ...(stages ? { stages } : {}),
    computed_rows: computedRows,
    totals_row: totalsRow,
    summary,
    updated_at: new Date().toISOString(),
  };
}
