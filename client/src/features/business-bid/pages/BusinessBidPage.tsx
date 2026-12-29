import { useMemo, useState } from 'react';
import { useToast } from '../../../shared/ui';
import {
  businessBidApi,
  type AppendixCalculationResult,
  type BoqCalculationResult,
  type PriceScheduleResult,
  type TotalConversionResult,
} from '../../../shared/api/business-bid';

type CalculatorTab = 'boq' | 'schedule' | 'total' | 'appendix';

interface BoqRow {
  code: string;
  name: string;
  unit: string;
  quantity: string;
  unitPrice: string;
}

interface AmountRow {
  name: string;
  amount: string;
}

interface OtherRow {
  category: string;
  name: string;
  amount: string;
}

interface ScheduleRow {
  name: string;
  unit: string;
  quantity: string;
  periodMultiplier: string;
  unitPrice: string;
  category: string;
}

const OTHER_CATEGORY_LABELS: Record<string, string> = {
  provisional_sum: '暂列金额',
  professional_estimate: '专业工程暂估价',
  daywork: '计日工',
  general_contracting_service: '总承包服务费',
};

const APPENDIX_SAMPLES: Record<string, { tableId: string; title: string; precision: string; stages: string; sumColumns: string; expectedDays: string; rows: unknown[] }> = {
  stage_matrix: {
    tableId: 'labor_plan',
    title: '劳动力分阶段投入计划',
    precision: '0',
    stages: '基础,主体,装饰',
    sumColumns: '',
    expectedDays: '',
    rows: [
      { name: '钢筋工', stage_values: { 基础: 10, 主体: 30, 装饰: 6 } },
      { name: '混凝土工', stage_values: { 基础: 8, 主体: 22, 装饰: 4 } },
    ],
  },
  column_sum: {
    tableId: 'main_equipment',
    title: '施工机械设备表',
    precision: '0',
    stages: '',
    sumColumns: '数量,功率',
    expectedDays: '',
    rows: [
      { name: '塔吊', 数量: 1, 功率: 50 },
      { name: '施工电梯', 数量: 2, 功率: 15 },
    ],
  },
  area_product_sum: {
    tableId: 'temp_land',
    title: '临时用地面积合计',
    precision: '2',
    stages: '',
    sumColumns: '',
    expectedDays: '',
    rows: [
      { name: '钢筋堆场', length: 10, width: 5, count: 2 },
      { name: '施工道路', area: 12.5 },
    ],
  },
  schedule_milestones: {
    tableId: 'schedule_plan',
    title: '施工进度计划',
    precision: '0',
    stages: '',
    sumColumns: '',
    expectedDays: '180',
    rows: [
      { name: '施工准备', start_day: 1, duration_days: 10 },
      { name: '主体施工', start_day: 11, end_day: 120 },
      { name: '竣工验收', start_day: 121, end_day: 150 },
    ],
  },
};

function apiErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: unknown; details?: { suggested_scale_factor?: unknown } } } } | null)?.response?.data;
  let message = String(data?.error || (error instanceof Error ? error.message : '') || fallback).trim() || fallback;
  const factor = data?.details?.suggested_scale_factor;
  if (typeof factor === 'number' && Number.isFinite(factor)) {
    message = `${message}（建议调减系数约 ${factor.toFixed(4)}）`;
  }
  return message;
}

function emptyBoqRow(): BoqRow {
  return { code: '', name: '', unit: '', quantity: '', unitPrice: '' };
}

function emptyScheduleRow(): ScheduleRow {
  return { name: '', unit: '', quantity: '1', periodMultiplier: '1', unitPrice: '', category: '' };
}

function fillBoqLine(row: BoqRow, key: keyof BoqRow, value: string): BoqRow {
  return { ...row, [key]: value };
}

function TableActions({
  onAdd,
  onRemove,
  addLabel,
  disabled,
}: {
  onAdd: () => void;
  onRemove?: () => void;
  addLabel: string;
  disabled: boolean;
}) {
  return (
    <div className="bid-calc-row-actions">
      <button type="button" className="bid-calc-link-button" onClick={onAdd} disabled={disabled}>+ {addLabel}</button>
      {onRemove && <button type="button" className="bid-calc-link-button is-danger" onClick={onRemove} disabled={disabled}>删除最后一行</button>}
    </div>
  );
}

function ObjectTable({ rows, emptyText = '暂无数据' }: { rows: Array<Record<string, unknown>>; emptyText?: string }) {
  const columns = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows) for (const key of Object.keys(row)) keys.add(key);
    return [...keys];
  }, [rows]);
  if (!rows.length) return <p className="bid-calc-empty">{emptyText}</p>;
  return (
    <div className="bid-calc-table-wrap">
      <table className="bid-calc-table">
        <thead>
          <tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => {
                const value = row[column];
                return <td key={column}>{typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '')}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BusinessBidPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<CalculatorTab>('boq');
  const [busy, setBusy] = useState<CalculatorTab | null>(null);
  const [error, setError] = useState('');

  const [boqProject, setBoqProject] = useState('示例工程');
  const [boqTax, setBoqTax] = useState('9');
  const [boqLimit, setBoqLimit] = useState('1000000');
  const [subRows, setSubRows] = useState<BoqRow[]>([
    { code: '010101001', name: '平整场地', unit: 'm2', quantity: '1000', unitPrice: '12.50' },
    { code: '010101002', name: '挖一般土方', unit: 'm3', quantity: '500', unitPrice: '35.80' },
  ]);
  const [unitRows, setUnitRows] = useState<BoqRow[]>([]);
  const [lumpRows, setLumpRows] = useState<AmountRow[]>([{ name: '安全文明施工费', amount: '25000' }]);
  const [otherRows, setOtherRows] = useState<OtherRow[]>([{ category: 'provisional_sum', name: '暂列金额', amount: '30000' }]);
  const [regRows, setRegRows] = useState<AmountRow[]>([{ name: '规费', amount: '8000' }]);
  const [boqResult, setBoqResult] = useState<BoqCalculationResult | null>(null);

  const [scheduleProject, setScheduleProject] = useState('示例设备采购');
  const [scheduleLimit, setScheduleLimit] = useState('');
  const [scheduleRows, setScheduleRows] = useState<ScheduleRow[]>([
    { name: '设备A', unit: '台', quantity: '2', periodMultiplier: '1', unitPrice: '1200.00', category: '设备' },
    { name: '安装服务', unit: '项', quantity: '1', periodMultiplier: '1', unitPrice: '800.00', category: '服务' },
  ]);
  const [scheduleResult, setScheduleResult] = useState<PriceScheduleResult | null>(null);

  const [totalAmount, setTotalAmount] = useState('1234567.89');
  const [totalLimit, setTotalLimit] = useState('');
  const [totalResult, setTotalResult] = useState<TotalConversionResult | null>(null);

  const [appendixKind, setAppendixKind] = useState('area_product_sum');
  const [appendixTableId, setAppendixTableId] = useState('temp_land');
  const [appendixTitle, setAppendixTitle] = useState('临时用地面积合计');
  const [appendixPrecision, setAppendixPrecision] = useState('2');
  const [appendixStages, setAppendixStages] = useState('');
  const [appendixSumColumns, setAppendixSumColumns] = useState('');
  const [appendixExpectedDays, setAppendixExpectedDays] = useState('');
  const [appendixRowsJson, setAppendixRowsJson] = useState(JSON.stringify(APPENDIX_SAMPLES.area_product_sum.rows, null, 2));
  const [appendixResult, setAppendixResult] = useState<AppendixCalculationResult | null>(null);

  const switchTab = (next: CalculatorTab) => {
    setTab(next);
    setError('');
  };

  const fillBoqExample = () => {
    setBoqProject('示例工程');
    setBoqTax('9');
    setBoqLimit('1000000');
    setSubRows([
      { code: '010101001', name: '平整场地', unit: 'm2', quantity: '1000', unitPrice: '12.50' },
      { code: '010101002', name: '挖一般土方', unit: 'm3', quantity: '500', unitPrice: '35.80' },
    ]);
    setUnitRows([]);
    setLumpRows([{ name: '安全文明施工费', amount: '25000' }]);
    setOtherRows([{ category: 'provisional_sum', name: '暂列金额', amount: '30000' }]);
    setRegRows([{ name: '规费', amount: '8000' }]);
    setBoqResult(null);
  };

  const fillScheduleExample = () => {
    setScheduleProject('示例设备采购');
    setScheduleLimit('');
    setScheduleRows([
      { name: '设备A', unit: '台', quantity: '2', periodMultiplier: '1', unitPrice: '1200.00', category: '设备' },
      { name: '安装服务', unit: '项', quantity: '1', periodMultiplier: '1', unitPrice: '800.00', category: '服务' },
    ]);
    setScheduleResult(null);
  };

  const fillAppendixExample = (kind = appendixKind) => {
    const sample = APPENDIX_SAMPLES[kind];
    if (!sample) return;
    setAppendixKind(kind);
    setAppendixTableId(sample.tableId);
    setAppendixTitle(sample.title);
    setAppendixPrecision(sample.precision);
    setAppendixStages(sample.stages);
    setAppendixSumColumns(sample.sumColumns);
    setAppendixExpectedDays(sample.expectedDays);
    setAppendixRowsJson(JSON.stringify(sample.rows, null, 2));
    setAppendixResult(null);
  };

  const submitBoq = async () => {
    setBusy('boq');
    setError('');
    try {
      const result = await businessBidApi.calculateBoq({
        project_name: boqProject,
        tax_rate: Number(boqTax) / 100,
        max_bid_limit_yuan: boqLimit.trim() || null,
        sub_items: subRows.map((row) => ({
          code: row.code, name: row.name, unit: row.unit, quantity: row.quantity, unit_price_yuan: row.unitPrice,
        })),
        unit_measure_items: unitRows.map((row) => ({
          code: row.code, name: row.name, unit: row.unit, quantity: row.quantity, unit_price_yuan: row.unitPrice,
        })),
        lump_measure_items: lumpRows.map((row) => ({ name: row.name, amount_yuan: row.amount })),
        other_items: otherRows.map((row) => ({ category: row.category, name: row.name, amount_yuan: row.amount })),
        regulatory_fee_items: regRows.map((row) => ({ name: row.name, amount_yuan: row.amount })),
      });
      setBoqResult(result);
      showToast(`含税投标总价：${result.summary.bid_total} 元（${result.summary.bid_total_uppercase}）`, 'success');
    } catch (submitError) {
      setBoqResult(null);
      setError(apiErrorMessage(submitError, '工程量清单计价失败'));
    } finally {
      setBusy(null);
    }
  };

  const submitSchedule = async () => {
    setBusy('schedule');
    setError('');
    try {
      const result = await businessBidApi.calculatePriceSchedule({
        project_name: scheduleProject,
        max_bid_limit_yuan: scheduleLimit.trim() || null,
        items: scheduleRows.map((row) => ({
          name: row.name,
          unit: row.unit,
          quantity: row.quantity,
          period_multiplier: row.periodMultiplier,
          unit_price_yuan: row.unitPrice,
          ...(row.category.trim() ? { category: row.category } : {}),
        })),
      });
      setScheduleResult(result);
      showToast(`分项报价合计：${result.summary.bid_total} 元（${result.summary.bid_total_uppercase}）`, 'success');
    } catch (submitError) {
      setScheduleResult(null);
      setError(apiErrorMessage(submitError, '分项报价计算失败'));
    } finally {
      setBusy(null);
    }
  };

  const submitTotal = async () => {
    setBusy('total');
    setError('');
    try {
      const result = await businessBidApi.convertTotal({
        total_amount_yuan: totalAmount,
        max_bid_limit_yuan: totalLimit.trim() || null,
      });
      setTotalResult(result);
      showToast('投标总价换算完成', 'success');
    } catch (submitError) {
      setTotalResult(null);
      setError(apiErrorMessage(submitError, '投标总价换算失败'));
    } finally {
      setBusy(null);
    }
  };

  const submitAppendix = async () => {
    setBusy('appendix');
    setError('');
    try {
      let rows: unknown;
      try {
        rows = JSON.parse(appendixRowsJson);
      } catch {
        throw new Error('行数据不是合法的 JSON');
      }
      const payload: Record<string, unknown> = {
        table_id: appendixTableId,
        title: appendixTitle,
        kind: appendixKind,
        precision: appendixPrecision === '' ? undefined : Number(appendixPrecision),
        rows,
      };
      if (appendixKind === 'stage_matrix') {
        payload.stages = appendixStages.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
      }
      if (appendixKind === 'column_sum') {
        payload.sum_columns = appendixSumColumns.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
      }
      if (appendixKind === 'schedule_milestones' && appendixExpectedDays.trim()) {
        payload.expected_total_days = Number(appendixExpectedDays);
      }
      const result = await businessBidApi.calculateAppendix(payload);
      setAppendixResult(result);
      showToast('工程附表核算完成', 'success');
    } catch (submitError) {
      setAppendixResult(null);
      setError(apiErrorMessage(submitError, '工程附表核算失败'));
    } finally {
      setBusy(null);
    }
  };

  const updateScheduleRow = (index: number, patch: Partial<ScheduleRow>) => {
    setScheduleRows((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };

  return (
    <div className="bid-calc-page">
      <header className="bid-calc-header">
        <div>
          <span className="section-kicker">投标 · 精确计算</span>
          <h1>投标计算器</h1>
          <p>复刻桌面技术方案商务填写中的精确计价能力：清单按整数分核算、含税总价与人民币大写联动、工程附表行列与工期核算。</p>
        </div>
      </header>

      <nav className="bid-calc-tabs" aria-label="计算器类型">
        {([
          ['boq', '建设工程清单'],
          ['schedule', '货物/服务分项报价'],
          ['total', '总价大写换算'],
          ['appendix', '工程附表核算'],
        ] as Array<[CalculatorTab, string]>).map(([id, label]) => (
          <button key={id} type="button" className={`bid-calc-tab${tab === id ? ' is-active' : ''}`} onClick={() => switchTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {error && <div className="bid-calc-error" role="alert">{error}</div>}

      {tab === 'boq' && (
        <section className="bid-calc-panel">
          <div className="bid-calc-panel-head">
            <div>
              <h2>建设工程清单计价</h2>
              <p>适用于分部分项、单价措施、总价措施、其他项目、规费与税金汇总。所有金额按整数分四舍五入，避免浮点误差。</p>
            </div>
            <button type="button" className="bid-calc-ghost" onClick={fillBoqExample} disabled={busy !== null}>填入示例</button>
          </div>

          <div className="bid-calc-form-grid">
            <label>
              <span>项目名称</span>
              <input value={boqProject} onChange={(event) => setBoqProject(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>税率（%）</span>
              <input type="number" step="0.01" min="0" max="100" value={boqTax} onChange={(event) => setBoqTax(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>最高投标限价（元，可空）</span>
              <input value={boqLimit} inputMode="decimal" onChange={(event) => setBoqLimit(event.target.value)} disabled={busy !== null} />
            </label>
          </div>

          <h3>分部分项清单</h3>
          <div className="bid-calc-table-wrap">
            <table className="bid-calc-table is-editable">
              <thead>
                <tr><th>项目编码</th><th>项目名称</th><th>单位</th><th>工程量</th><th>综合单价（元）</th></tr>
              </thead>
              <tbody>
                {subRows.map((row, index) => (
                  <tr key={index}>
                    <td><input value={row.code} onChange={(event) => setSubRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'code', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.name} onChange={(event) => setSubRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'name', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.unit} onChange={(event) => setSubRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'unit', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.quantity} inputMode="decimal" onChange={(event) => setSubRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'quantity', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.unitPrice} inputMode="decimal" onChange={(event) => setSubRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'unitPrice', event.target.value) : item)))} disabled={busy !== null} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TableActions
            addLabel="添加分部分项"
            disabled={busy !== null}
            onAdd={() => setSubRows((current) => [...current, emptyBoqRow()])}
            onRemove={subRows.length > 1 ? () => setSubRows((current) => current.slice(0, -1)) : undefined}
          />

          <h3>单价措施项目</h3>
          <div className="bid-calc-table-wrap">
            <table className="bid-calc-table is-editable">
              <thead>
                <tr><th>项目编码</th><th>项目名称</th><th>单位</th><th>工程量</th><th>综合单价（元）</th></tr>
              </thead>
              <tbody>
                {unitRows.length ? unitRows.map((row, index) => (
                  <tr key={index}>
                    <td><input value={row.code} onChange={(event) => setUnitRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'code', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.name} onChange={(event) => setUnitRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'name', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.unit} onChange={(event) => setUnitRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'unit', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.quantity} inputMode="decimal" onChange={(event) => setUnitRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'quantity', event.target.value) : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.unitPrice} inputMode="decimal" onChange={(event) => setUnitRows((current) => current.map((item, i) => (i === index ? fillBoqLine(item, 'unitPrice', event.target.value) : item)))} disabled={busy !== null} /></td>
                  </tr>
                )) : (
                  <tr><td colSpan={5} className="bid-calc-empty">暂无单价措施项目，可点击下方按钮添加。</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <TableActions
            addLabel="添加单价措施"
            disabled={busy !== null}
            onAdd={() => setUnitRows((current) => [...current, emptyBoqRow()])}
            onRemove={unitRows.length ? () => setUnitRows((current) => current.slice(0, -1)) : undefined}
          />

          <div className="bid-calc-two-columns">
            <div>
              <h3>总价措施项目</h3>
              <div className="bid-calc-table-wrap">
                <table className="bid-calc-table is-editable">
                  <thead><tr><th>项目名称</th><th>金额（元）</th></tr></thead>
                  <tbody>
                    {lumpRows.length ? lumpRows.map((row, index) => (
                      <tr key={index}>
                        <td><input value={row.name} onChange={(event) => setLumpRows((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))} disabled={busy !== null} /></td>
                        <td><input value={row.amount} inputMode="decimal" onChange={(event) => setLumpRows((current) => current.map((item, i) => (i === index ? { ...item, amount: event.target.value } : item)))} disabled={busy !== null} /></td>
                      </tr>
                    )) : <tr><td colSpan={2} className="bid-calc-empty">暂无总价措施项目。</td></tr>}
                  </tbody>
                </table>
              </div>
              <TableActions
                addLabel="添加总价措施"
                disabled={busy !== null}
                onAdd={() => setLumpRows((current) => [...current, { name: '', amount: '' }])}
                onRemove={lumpRows.length ? () => setLumpRows((current) => current.slice(0, -1)) : undefined}
              />
            </div>
            <div>
              <h3>规费</h3>
              <div className="bid-calc-table-wrap">
                <table className="bid-calc-table is-editable">
                  <thead><tr><th>项目名称</th><th>金额（元）</th></tr></thead>
                  <tbody>
                    {regRows.length ? regRows.map((row, index) => (
                      <tr key={index}>
                        <td><input value={row.name} onChange={(event) => setRegRows((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))} disabled={busy !== null} /></td>
                        <td><input value={row.amount} inputMode="decimal" onChange={(event) => setRegRows((current) => current.map((item, i) => (i === index ? { ...item, amount: event.target.value } : item)))} disabled={busy !== null} /></td>
                      </tr>
                    )) : <tr><td colSpan={2} className="bid-calc-empty">暂无规费项目。</td></tr>}
                  </tbody>
                </table>
              </div>
              <TableActions
                addLabel="添加规费"
                disabled={busy !== null}
                onAdd={() => setRegRows((current) => [...current, { name: '', amount: '' }])}
                onRemove={regRows.length ? () => setRegRows((current) => current.slice(0, -1)) : undefined}
              />
            </div>
          </div>

          <h3>其他项目</h3>
          <div className="bid-calc-table-wrap">
            <table className="bid-calc-table is-editable">
              <thead><tr><th>类别</th><th>项目名称</th><th>金额（元）</th></tr></thead>
              <tbody>
                {otherRows.length ? otherRows.map((row, index) => (
                  <tr key={index}>
                    <td>
                      <select value={row.category} onChange={(event) => setOtherRows((current) => current.map((item, i) => (i === index ? { ...item, category: event.target.value } : item)))} disabled={busy !== null}>
                        {Object.entries(OTHER_CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </td>
                    <td><input value={row.name} onChange={(event) => setOtherRows((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))} disabled={busy !== null} /></td>
                    <td><input value={row.amount} inputMode="decimal" onChange={(event) => setOtherRows((current) => current.map((item, i) => (i === index ? { ...item, amount: event.target.value } : item)))} disabled={busy !== null} /></td>
                  </tr>
                )) : <tr><td colSpan={3} className="bid-calc-empty">暂无其他项目。</td></tr>}
              </tbody>
            </table>
          </div>
          <TableActions
            addLabel="添加其他项目"
            disabled={busy !== null}
            onAdd={() => setOtherRows((current) => [...current, { category: 'provisional_sum', name: '', amount: '' }])}
            onRemove={otherRows.length ? () => setOtherRows((current) => current.slice(0, -1)) : undefined}
          />

          <div className="bid-calc-actions">
            <button type="button" className="bid-calc-primary" onClick={() => void submitBoq()} disabled={busy !== null}>
              {busy === 'boq' ? '计算中…' : '计算清单总价'}
            </button>
          </div>

          {boqResult && (
            <div className="bid-calc-result">
              <div className="bid-calc-total-card">
                <span>含税投标总价</span>
                <strong>¥ {boqResult.summary.bid_total}</strong>
                <p>人民币大写：{boqResult.summary.bid_total_uppercase}</p>
              </div>
              <div className="bid-calc-metrics">
                {[
                  ['分部分项合计', boqResult.summary.sub_total],
                  ['措施项目合计', boqResult.summary.measure_total],
                  ['其他项目合计', boqResult.summary.other_total],
                  ['规费合计', boqResult.summary.regulatory_fee_total],
                  ['税前造价', boqResult.summary.pre_tax_total],
                  [`税金（${(boqResult.tax_rate * 100).toFixed(2)}%）`, boqResult.summary.tax_amount],
                ].map(([label, value]) => <article key={label}><span>{label}</span><strong>¥ {value}</strong></article>)}
              </div>
              <h3>分部分项明细</h3>
              <ObjectTable rows={(boqResult.sub_items as Array<Record<string, unknown>>) || []} />
            </div>
          )}
        </section>
      )}

      {tab === 'schedule' && (
        <section className="bid-calc-panel">
          <div className="bid-calc-panel-head">
            <div>
              <h2>货物 / 服务分项报价</h2>
              <p>按数量、周期倍数、单价精确计算各行合价与投标总价，支持分类小计与最高限价核验。</p>
            </div>
            <button type="button" className="bid-calc-ghost" onClick={fillScheduleExample} disabled={busy !== null}>填入示例</button>
          </div>
          <div className="bid-calc-form-grid">
            <label>
              <span>项目名称</span>
              <input value={scheduleProject} onChange={(event) => setScheduleProject(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>最高投标限价（元，可空）</span>
              <input value={scheduleLimit} inputMode="decimal" onChange={(event) => setScheduleLimit(event.target.value)} disabled={busy !== null} />
            </label>
          </div>
          <div className="bid-calc-table-wrap">
            <table className="bid-calc-table is-editable">
              <thead>
                <tr><th>名称</th><th>单位</th><th>数量</th><th>周期倍数</th><th>单价（元）</th><th>分类（可空）</th></tr>
              </thead>
              <tbody>
                {scheduleRows.map((row, index) => (
                  <tr key={index}>
                    <td><input value={row.name} onChange={(event) => updateScheduleRow(index, { name: event.target.value })} disabled={busy !== null} /></td>
                    <td><input value={row.unit} onChange={(event) => updateScheduleRow(index, { unit: event.target.value })} disabled={busy !== null} /></td>
                    <td><input value={row.quantity} inputMode="decimal" onChange={(event) => updateScheduleRow(index, { quantity: event.target.value })} disabled={busy !== null} /></td>
                    <td><input value={row.periodMultiplier} inputMode="decimal" onChange={(event) => updateScheduleRow(index, { periodMultiplier: event.target.value })} disabled={busy !== null} /></td>
                    <td><input value={row.unitPrice} inputMode="decimal" onChange={(event) => updateScheduleRow(index, { unitPrice: event.target.value })} disabled={busy !== null} /></td>
                    <td><input value={row.category} onChange={(event) => updateScheduleRow(index, { category: event.target.value })} disabled={busy !== null} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TableActions
            addLabel="添加报价项"
            disabled={busy !== null}
            onAdd={() => setScheduleRows((current) => [...current, emptyScheduleRow()])}
            onRemove={scheduleRows.length > 1 ? () => setScheduleRows((current) => current.slice(0, -1)) : undefined}
          />
          <div className="bid-calc-actions">
            <button type="button" className="bid-calc-primary" onClick={() => void submitSchedule()} disabled={busy !== null}>
              {busy === 'schedule' ? '计算中…' : '计算分项报价'}
            </button>
          </div>
          {scheduleResult && (
            <div className="bid-calc-result">
              <div className="bid-calc-total-card">
                <span>投标总价</span>
                <strong>¥ {scheduleResult.summary.bid_total}</strong>
                <p>人民币大写：{scheduleResult.summary.bid_total_uppercase}</p>
              </div>
              {scheduleResult.category_subtotals.length > 0 && (
                <div className="bid-calc-metrics">
                  {scheduleResult.category_subtotals.map((item) => (
                    <article key={item.category}><span>{item.category}（{item.item_count} 项）</span><strong>¥ {item.subtotal}</strong></article>
                  ))}
                </div>
              )}
              <h3>报价明细</h3>
              <ObjectTable rows={scheduleResult.items} />
            </div>
          )}
        </section>
      )}

      {tab === 'total' && (
        <section className="bid-calc-panel">
          <div className="bid-calc-panel-head">
            <div>
              <h2>投标总价标准化与大写换算</h2>
              <p>将已上传清单的总价按整数分标准化，生成人民币大写，并可核验是否超过最高投标限价。</p>
            </div>
          </div>
          <div className="bid-calc-form-grid">
            <label>
              <span>投标总价（元）</span>
              <input value={totalAmount} inputMode="decimal" onChange={(event) => setTotalAmount(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>最高投标限价（元，可空）</span>
              <input value={totalLimit} inputMode="decimal" onChange={(event) => setTotalLimit(event.target.value)} disabled={busy !== null} />
            </label>
          </div>
          <div className="bid-calc-actions">
            <button type="button" className="bid-calc-primary" onClick={() => void submitTotal()} disabled={busy !== null}>
              {busy === 'total' ? '换算中…' : '换算总价与大写'}
            </button>
          </div>
          {totalResult && (
            <div className="bid-calc-result">
              <div className="bid-calc-total-card">
                <span>标准化投标总价</span>
                <strong>¥ {totalResult.total_amount_yuan}</strong>
                <p>人民币大写：{totalResult.total_amount_uppercase}</p>
                <small>整数分：{totalResult.total_amount_cents} 分</small>
              </div>
            </div>
          )}
        </section>
      )}

      {tab === 'appendix' && (
        <section className="bid-calc-panel">
          <div className="bid-calc-panel-head">
            <div>
              <h2>工程附表核算</h2>
              <p>移植桌面工程附表计算工具：分阶段投入矩阵、数值列求和、面积乘积合计、进度计划工期跨度与总工期校验。</p>
            </div>
            <button type="button" className="bid-calc-ghost" onClick={() => fillAppendixExample()} disabled={busy !== null}>填入当前类型示例</button>
          </div>
          <div className="bid-calc-form-grid">
            <label>
              <span>核算类型</span>
              <select value={appendixKind} onChange={(event) => setAppendixKind(event.target.value)} disabled={busy !== null}>
                <option value="stage_matrix">分阶段投入矩阵（stage_matrix）</option>
                <option value="column_sum">数值列求和（column_sum）</option>
                <option value="area_product_sum">面积乘积合计（area_product_sum）</option>
                <option value="schedule_milestones">进度计划工期（schedule_milestones）</option>
              </select>
            </label>
            <label>
              <span>附表标识（table_id）</span>
              <input value={appendixTableId} onChange={(event) => setAppendixTableId(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>附表名称</span>
              <input value={appendixTitle} onChange={(event) => setAppendixTitle(event.target.value)} disabled={busy !== null} />
            </label>
            <label>
              <span>小数位（0~4）</span>
              <input type="number" min="0" max="4" value={appendixPrecision} onChange={(event) => setAppendixPrecision(event.target.value)} disabled={busy !== null} />
            </label>
            {appendixKind === 'stage_matrix' && (
              <label>
                <span>阶段列（逗号分隔）</span>
                <input value={appendixStages} onChange={(event) => setAppendixStages(event.target.value)} disabled={busy !== null} />
              </label>
            )}
            {appendixKind === 'column_sum' && (
              <label>
                <span>求和列（逗号分隔）</span>
                <input value={appendixSumColumns} onChange={(event) => setAppendixSumColumns(event.target.value)} disabled={busy !== null} />
              </label>
            )}
            {appendixKind === 'schedule_milestones' && (
              <label>
                <span>规定总工期（日历天，可空）</span>
                <input type="number" min="0" value={appendixExpectedDays} onChange={(event) => setAppendixExpectedDays(event.target.value)} disabled={busy !== null} />
              </label>
            )}
          </div>
          <label className="bid-calc-json-field">
            <span>行数据（JSON 数组，按类型提供字段）</span>
            <textarea
              value={appendixRowsJson}
              onChange={(event) => setAppendixRowsJson(event.target.value)}
              rows={10}
              spellCheck={false}
              disabled={busy !== null}
            />
          </label>
          <p className="bid-calc-hint">
            stage_matrix：每行 name + stage_values；column_sum：行对象中的数值字段；area_product_sum：length/width/count 或 area；schedule_milestones：name/start_day/duration_days 或 end_day。
          </p>
          <div className="bid-calc-actions">
            <button type="button" className="bid-calc-primary" onClick={() => void submitAppendix()} disabled={busy !== null}>
              {busy === 'appendix' ? '核算中…' : '计算工程附表'}
            </button>
          </div>
          {appendixResult && (
            <div className="bid-calc-result">
              <div className="bid-calc-metrics">
                {Object.entries(appendixResult.summary || {}).map(([key, value]) => (
                  <article key={key}><span>{key}</span><strong>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</strong></article>
                ))}
              </div>
              <h3>核算明细</h3>
              <ObjectTable rows={appendixResult.computed_rows} />
              {appendixResult.totals_row && (
                <>
                  <h3>合计行</h3>
                  <ObjectTable rows={[appendixResult.totals_row]} />
                </>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default BusinessBidPage;
