import { http } from './http';

export interface BoqSummary {
  sub_total: string;
  unit_measure_total: string;
  lump_measure_total: string;
  measure_total: string;
  other_total: string;
  regulatory_fee_total: string;
  pre_tax_total: string;
  tax_amount: string;
  bid_total: string;
  bid_total_uppercase: string;
}

export interface BoqCalculationResult {
  project_name: string;
  tax_rate: number;
  max_bid_limit_yuan: number | null;
  summary: BoqSummary;
  [key: string]: unknown;
}

export interface PriceScheduleResult {
  project_name: string;
  max_bid_limit_yuan: number | null;
  summary: {
    item_count: number;
    bid_total: string;
    bid_total_uppercase: string;
  };
  category_subtotals: Array<{ category: string; item_count: number; subtotal: string }>;
  items: Array<Record<string, unknown>>;
}

export interface TotalConversionResult {
  total_amount_yuan: string;
  total_amount_cents: number;
  total_amount_uppercase: string;
  max_bid_limit_yuan: number | null;
  within_limit: boolean;
}

export interface AppendixCalculationResult {
  table_id: string;
  kind: string;
  precision: number;
  computed_rows: Array<Record<string, unknown>>;
  totals_row: Record<string, unknown> | null;
  summary: Record<string, unknown>;
}

export const businessBidApi = {
  calculateBoq(input: unknown): Promise<BoqCalculationResult> {
    return http.post<BoqCalculationResult>('/technical-plan/calculator/boq', input).then((res) => res.data);
  },
  calculatePriceSchedule(input: unknown): Promise<PriceScheduleResult> {
    return http.post<PriceScheduleResult>('/technical-plan/calculator/price-schedule', input).then((res) => res.data);
  },
  convertTotal(input: unknown): Promise<TotalConversionResult> {
    return http.post<TotalConversionResult>('/technical-plan/calculator/total', input).then((res) => res.data);
  },
  calculateAppendix(input: unknown): Promise<AppendixCalculationResult> {
    return http.post<AppendixCalculationResult>('/technical-plan/calculator/appendix', input).then((res) => res.data);
  },
};
