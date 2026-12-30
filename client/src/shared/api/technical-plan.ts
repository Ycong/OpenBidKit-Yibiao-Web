// 技术方案命名空间的 Web 实现：window.yibiao.technicalPlan.* 的底层。
// 按用户隔离——服务端用 JWT 里的 userId 过滤。DTO 形状与服务端 store 装配结果一致
// （顶层标量 camelCase，嵌套 task/plan/runtime/section/facts/outline 多为 snake_case）。
// 导入走 multipart（FormData），axios 自动设置 multipart/form-data 边界。
import { http } from './http';

export interface TechnicalPlanState {
  [key: string]: unknown;
}

export interface ImportResult {
  success: boolean;
  message?: string;
  state: TechnicalPlanState;
  markdown: string;
}

export interface OriginalPlanRestorationStats {
  source_hash: string;
  total_words: number;
  restored_words: number;
  rate: number | null;
  total_images: number;
  restored_images: number;
  total_segments: number;
  restored_segments: number;
}

export interface OriginalPlanRestorationResult extends OriginalPlanRestorationStats {
  ok: boolean;
  available: boolean;
}

export const technicalPlanApi = {
  loadState(): Promise<TechnicalPlanState> {
    return http.get<TechnicalPlanState>('/technical-plan/state').then((r) => r.data);
  },
  updateStep(step: string): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/step', { step }).then((r) => r.data);
  },
  setWorkflowKind(workflowKind: string): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/workflow-kind', { workflowKind }).then((r) => r.data);
  },
  switchWorkflowKind(workflowKind: string): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/switch-workflow-kind', { workflowKind }).then((r) => r.data);
  },
  saveBidAnalysisConfig(payload: { mode: string; selectedTaskIds: string[]; bidSectionMode?: string; bidSectionAutoEnabled?: boolean }): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/bid-analysis-config', payload).then((r) => r.data);
  },
  saveOutlineConfig(payload: { referenceKnowledgeDocumentIds: string[]; outlineExpansionMode?: string; outlineMode?: string; mirrorProcurementEnabled?: boolean; outlineWordControlOptions?: unknown }): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/outline-config', payload).then((r) => r.data);
  },
  saveOutline(payload: unknown): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/outline', payload).then((r) => r.data);
  },
  saveGlobalFacts(globalFacts: unknown): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/global-facts', { globalFacts }).then((r) => r.data);
  },
  saveContentGenerationOptions(options: unknown): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/content-generation-options', { options }).then((r) => r.data);
  },
  saveChapterContent(payload: { nodeId: string; content: string }): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/chapter-content', payload).then((r) => r.data);
  },
  selectBidSection(selectedSection: unknown): Promise<{ success: boolean; message?: string; state: TechnicalPlanState; markdown: string }> {
    return http
      .post<{ success: boolean; message?: string; state: TechnicalPlanState; markdown: string }>('/technical-plan/select-bid-section', { selectedSection })
      .then((r) => r.data);
  },
  clear(): Promise<{ success: boolean; message?: string; state: TechnicalPlanState }> {
    return http.post<{ success: boolean; message?: string; state: TechnicalPlanState }>('/technical-plan/clear').then((r) => r.data);
  },
  readTenderMarkdown(): Promise<string> {
    return http.get<string>('/technical-plan/tender-markdown').then((r) => r.data ?? '');
  },
  readTenderSourceMarkdown(sourceId: string): Promise<string> {
    return http.get<string>(`/technical-plan/tender-source-markdown/${encodeURIComponent(sourceId)}`).then((r) => r.data ?? '');
  },
  readOriginalPlanMarkdown(): Promise<string> {
    return http.get<string>('/technical-plan/original-plan-markdown').then((r) => r.data ?? '');
  },
  getOriginalPlanRestoration(): Promise<OriginalPlanRestorationResult> {
    return http.get<OriginalPlanRestorationResult>('/technical-plan/original-plan-restoration').then((r) => r.data);
  },
  checkBidSections(): Promise<{ hasMultiple: boolean; totalDeclared: number | null }> {
    return http.get<{ hasMultiple: boolean; totalDeclared: number | null }>('/technical-plan/bid-sections').then((r) => r.data);
  },
  importTenderDocument(files: File[]): Promise<ImportResult> {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f, f.name));
    return http.post<ImportResult>('/technical-plan/import-tender-document', fd).then((r) => r.data);
  },
  importOriginalPlanDocument(files: File[]): Promise<ImportResult> {
    const fd = new FormData();
    if (files[0]) fd.append('file', files[0], files[0].name);
    return http.post<ImportResult>('/technical-plan/import-original-plan-document', fd).then((r) => r.data);
  },
  removeTenderDocument(sourceId: string): Promise<ImportResult> {
    return http.delete<ImportResult>(`/technical-plan/tender-documents/${encodeURIComponent(sourceId)}`).then((r) => r.data);
  },
  removeOriginalPlanDocument(): Promise<{ success: boolean; message?: string; state: TechnicalPlanState }> {
    return http.delete<{ success: boolean; message?: string; state: TechnicalPlanState }>('/technical-plan/original-plan').then((r) => r.data);
  },
  importPricedBoqDocument(files: File[]): Promise<ImportResult> {
    const fd = new FormData();
    if (files[0]) fd.append('file', files[0], files[0].name);
    return http.post<ImportResult>('/technical-plan/priced-boq-document', fd).then((r) => r.data);
  },
  removePricedBoqDocument(): Promise<{ success: boolean; message?: string; state: TechnicalPlanState }> {
    return http.delete<{ success: boolean; message?: string; state: TechnicalPlanState }>('/technical-plan/priced-boq-document').then((r) => r.data);
  },
  readPricedBoqMarkdown(): Promise<string> {
    return http.get<string>('/technical-plan/priced-boq-markdown').then((r) => r.data ?? '');
  },
  enableDocumentAdjustment(): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/document-adjustment/enable', {}).then((r) => r.data);
  },
  disableDocumentAdjustment(): Promise<TechnicalPlanState> {
    return http.post<TechnicalPlanState>('/technical-plan/document-adjustment/disable', {}).then((r) => r.data);
  },
  getLatestExportFailure(): Promise<{ ok: boolean; failure: ExportFailureRecord | null }> {
    return http.get<{ ok: boolean; failure: ExportFailureRecord | null }>('/technical-plan/export-failure/latest').then((r) => r.data);
  },
  getBidTemplate(): Promise<BidTemplateState> {
    return http.get<BidTemplateState>('/technical-plan/bid-template').then((r) => r.data);
  },
  extractBidTemplate(sourceSelections?: Record<string, string>): Promise<BidTemplateExtractResult> {
    // 含 AI 语义分类（通读模版正文），耗时可能超过默认 30s，单独放宽超时。
    return http.post<BidTemplateExtractResult>(
      '/technical-plan/bid-template/extract',
      sourceSelections && Object.keys(sourceSelections).length ? { sourceSelections } : {},
      { timeout: 300000 },
    ).then((r) => r.data);
  },
  saveBidTemplateFields(values: unknown[], ruleTables: BidTemplateRuleTableFill[] = []): Promise<{ ok: boolean; filled: boolean; fieldCount: number; warnings?: string[] }> {
    return http.post<{ ok: boolean; filled: boolean; fieldCount: number; warnings?: string[] }>('/technical-plan/bid-template/fields', { values, ruleTables }).then((r) => r.data);
  },
  getBidTemplateLayout(): Promise<{ ok: boolean; layout: BidTemplateLayout }> {
    return http.get<{ ok: boolean; layout: BidTemplateLayout }>('/technical-plan/bid-template/layout').then((r) => r.data);
  },
  checkBidTemplateLayout(): Promise<{ ok: boolean; report: BidTemplateLayoutCheckReport }> {
    return http.post<{ ok: boolean; report: BidTemplateLayoutCheckReport }>('/technical-plan/bid-template/layout-check', {}, { timeout: 120000 }).then((r) => r.data);
  },
  getBidTemplateAttachments(): Promise<{ ok: boolean; attachments: BidTemplateAttachment[] }> {
    return http.get<{ ok: boolean; attachments: BidTemplateAttachment[] }>('/technical-plan/bid-template/attachments').then((r) => r.data);
  },
  uploadBidTemplateAttachment(file: File): Promise<{ ok: boolean; attachment: BidTemplateAttachment }> {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return http.post<{ ok: boolean; attachment: BidTemplateAttachment }>('/technical-plan/bid-template/attachments', fd).then((r) => r.data);
  },
  uploadBidTemplateAttachments(files: File[]): Promise<{ ok: boolean; attachment?: BidTemplateAttachment; attachments: BidTemplateAttachment[] }> {
    const fd = new FormData();
    files.forEach((file) => fd.append('files', file, file.name));
    return http.post<{ ok: boolean; attachment?: BidTemplateAttachment; attachments: BidTemplateAttachment[] }>('/technical-plan/bid-template/attachments', fd).then((r) => r.data);
  },
  getBidTemplateAssetImages(): Promise<{ ok: boolean; images: BidTemplateAssetImage[] }> {
    return http.get<{ ok: boolean; images: BidTemplateAssetImage[] }>('/technical-plan/bid-template/asset-images').then((r) => r.data);
  },
  importBidTemplateAttachmentFromAsset(payload: { library: string; itemId: string; fileId: string; certId?: string; fieldId?: string }): Promise<{ ok: boolean; attachment: BidTemplateAttachment; binding?: BidTemplateEvidenceBinding }> {
    return http.post<{ ok: boolean; attachment: BidTemplateAttachment; binding?: BidTemplateEvidenceBinding }>('/technical-plan/bid-template/attachments/from-asset', payload).then((r) => r.data);
  },
  getBidTemplateEvidence(): Promise<{ ok: boolean; bindings: BidTemplateEvidenceBinding[]; credentialFactsSections: string[] }> {
    return http.get<{ ok: boolean; bindings: BidTemplateEvidenceBinding[]; credentialFactsSections: string[] }>('/technical-plan/bid-template/evidence').then((r) => r.data);
  },
  generateBidTemplateRuleTables(): Promise<BidTemplateRuleTablesGenerateResult> {
    return http.post<BidTemplateRuleTablesGenerateResult>('/technical-plan/bid-template/rule-tables/generate', {}, { timeout: 300000 }).then((r) => r.data);
  },
  generateBusinessTables(payload: { itemId?: string; itemIds?: string[] } = {}): Promise<BusinessTablesGenerateResult> {
    return http.post<BusinessTablesGenerateResult>('/technical-plan/business-tables/generate', payload).then((r) => r.data);
  },
};

export interface BusinessTablesGenerateResult {
  ok: boolean;
  generated: Array<{ id: string; title: string; contentMode: string; content: string }>;
  warnings: string[];
  state: TechnicalPlanState;
}

export interface BidTemplateFieldDefinition {
  id: string;
  name: string;
  subject?: string;
  section?: string;
  fill_by?: string;
  signature?: boolean;
  instruction?: string;
  kind?: string;
  options?: string[];
  table_id?: string;
  row?: number;
  entry?: boolean;
  context?: string;
}

export interface BidTemplateFieldsDefinition {
  version?: number;
  chapters?: Array<Record<string, unknown>>;
  fields?: BidTemplateFieldDefinition[];
}

export interface BidTemplateMetaInfo {
  chapters?: Array<{
    id?: string;
    title?: string;
    auto_fill?: boolean;
    rule_page?: boolean;
    content_mode?: string;
    rule_basis?: string;
    source?: string;
    start_block?: number;
    end_block?: number;
    /** 多份招标原件均命中该章节时的全部候选来源；首个为自动选用来源。 */
    source_candidates?: string[];
  }>;
  warnings?: string[];
  extractedAt?: string;
  fieldCount?: number;
  candidateCount?: number;
  classificationSource?: 'ai' | 'local' | 'none';
  aiGroupCount?: number;
  aiRepairRounds?: number;
  positionCount?: number;
  removalCount?: number;
  repeatCount?: number;
  tableExpansionCount?: number;
  layoutCheck?: { ok: boolean; errors: number; warnings: number; checkedAt?: string };
}

export interface BidTemplateState {
  ok: boolean;
  meta: BidTemplateMetaInfo | null;
  fields: BidTemplateFieldsDefinition | null;
  candidates?: unknown[];
  values?: Record<string, unknown> | null;
  ruleTables?: BidTemplateRuleTableFill[] | null;
  hasFilled: boolean;
  tenderSources?: BidTemplateTenderSource[];
  evidenceBindings?: BidTemplateEvidenceBinding[];
}

/** 招标原件来源状态（商务模板抽取前提示可用 Word 原件）。 */
export interface BidTemplateTenderSource {
  id: string;
  fileName: string;
  sourceDocxPath?: string;
  sourceDocxError?: string;
  pdfHasTextLayer?: boolean;
}

/** 附件字段 ← 资信库图片证据绑定。 */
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
  path: string;
  boundAt: string;
}

/** 商务模板版式片段：文字（可带加粗、下划线）、行内字段、换行或制表位。 */
export interface BidTemplateLayoutSegment {
  text?: string;
  bold?: boolean;
  underline?: boolean;
  heading_number?: boolean;
  field_id?: string;
  break?: boolean;
  tab?: boolean;
}

export interface BidTemplateLayoutCell {
  column?: number;
  col_span?: number;
  row_span?: number;
  /** 只在单元格显式去掉四边边框时为 false。 */
  borders?: boolean;
  blocks: BidTemplateLayoutBlock[];
}

/** 商务模板版式块：段落、表格或块级字段控件；缩进以 em 计，size 为磅值。 */
export interface BidTemplateLayoutBlock {
  type: 'paragraph' | 'table' | 'field';
  index?: number;
  align?: 'center' | 'right' | 'justify';
  indent?: { first_line?: number; left?: number };
  heading?: boolean;
  label?: string;
  size?: number;
  segments?: BidTemplateLayoutSegment[];
  columns?: number[];
  borders?: boolean;
  rows?: Array<{ cells: BidTemplateLayoutCell[] }>;
  field_id?: string;
  blocks?: BidTemplateLayoutBlock[];
}

/** read-template-layout 产出的最终商务模板版式。 */
export interface BidTemplateLayout {
  version?: number;
  base_size: number;
  blocks: BidTemplateLayoutBlock[];
}

/** 商务模板附件图片：path 为工作区相对路径，直接用于 fill-template-fields 的 image。 */
export interface BidTemplateAttachment {
  name: string;
  path: string;
  size: number;
}

/** 资信库中可供商务模板附件选择的图片。 */
export interface BidTemplateAssetImage {
  id: string;
  library: string;
  libraryLabel: string;
  group: string;
  label: string;
  name: string;
  itemId: string;
  certId?: string;
  fileId: string;
  /** 带鉴权拉取缩略图的接口路径。 */
  fileUrl: string;
}

/** 规则表回填结构（fill-template-fields 的 rule_tables，RuleTableWriter 契约）。 */
export interface BidTemplateRuleTableFill {
  field_ids?: string[];
  slot?: string;
  /** 清单表以给定 columns/rows 整表替换；表格位置与照原表填写不写。 */
  rebuild?: boolean;
  columns?: string[];
  rows: Array<{
    from?: number;
    like?: number;
    group?: string;
    values?: string[];
    cells?: Array<{ column: number; value: string }>;
  }>;
}

export interface BidTemplateRuleTablesGenerateResult {
  ok: boolean;
  ruleTables: BidTemplateRuleTableFill[];
  tableCount: number;
  rowCount: number;
  unresolved: Array<{ table_id?: string; slot?: string; row?: number; column?: string; reason: string }>;
  warnings: string[];
  repairRounds?: number;
}

export interface BidTemplateExtractResult {
  ok: boolean;
  meta: BidTemplateState['meta'];
  fieldCount: number;
  candidateCount?: number;
  classificationSource?: 'ai' | 'local' | 'none';
  candidates: unknown[];
}

/** 商务模板版式校验问题（字段槽位 / 规则表 / 页码引用 / 导出结构）。 */
export interface BidTemplateLayoutIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  path?: string;
  fieldId?: string;
  fieldName?: string;
  chapterId?: string;
  tableId?: string;
  row?: number;
  column?: number;
}

/** 版式校验报告（服务端 layout-check.json 同结构）。 */
export interface BidTemplateLayoutCheckReport {
  ok: boolean;
  scope: 'bid-template';
  skipped?: boolean;
  checkedAt?: string;
  summary: {
    errors: number;
    warnings: number;
    infos: number;
    fieldCount: number;
    slotCount: number;
    tableCount: number;
    ruleTableCount: number;
    pageRefCount: number;
  };
  issues: BidTemplateLayoutIssue[];
}

/** 导出失败现场（服务端 technical-plan/export-failures/<id>/failure.json 摘要）。 */
export interface ExportFailureRecord {
  id: string;
  at: string;
  errors: Array<{ message: string; code?: string; stack?: string }>;
  snapshot: { project_name?: string; export_format?: unknown; workspaceDir?: string };
  details: { phase?: string; issues?: Array<{ section?: string; file?: string; problems?: string[] }> };
  dir?: string;
}

/** 正文 AI 调整任务统计（stats.adjustment）。 */
export interface DocumentAdjustmentStats {
  origin?: 'adjust' | 'export';
  requirement?: string;
  section_ids?: string[];
  failure_id?: string;
  phase?: 'preparing' | 'adjusting' | 'refreshing' | 'verifying' | 'completed' | 'error' | 'paused';
  summary?: string;
  changed_node_ids?: string[];
  content_revision?: string;
  rule_page_recompile?: boolean;
  export_verified?: boolean;
  warnings?: string[];
}

export interface BidTemplateAutoFillEvidence {
  source: string;
  ref?: string;
  quote?: string;
}

export interface BidTemplateAutoFillFillValue {
  id: string;
  value?: string;
  selected?: string[];
  option?: string;
  blank?: boolean;
}

export interface BidTemplateAutoFillSuggestion {
  id: string;
  name: string;
  kind: 'text' | 'choice' | 'select';
  action: 'value' | 'option' | 'selected' | 'blank' | 'needs_review';
  confidence: number;
  needsReview: boolean;
  fill?: BidTemplateAutoFillFillValue;
  evidence: BidTemplateAutoFillEvidence[];
  reason?: string;
}

export interface BidTemplateAutoFillSummary {
  candidates: number;
  suggested: number;
  blank: number;
  needsReview: number;
  skippedExisting: number;
  batches: number;
}
