import type { OutlineData, OutlineExpansionMode, OutlineMode, OutlineWordControlOptions, ProposalStructureCoverage } from '../../shared/types';
import type { BidTemplateAutoFillSuggestion, BidTemplateAutoFillSummary } from '../../shared/api/technical-plan';

export type TechnicalPlanStep = 'document-analysis' | 'bid-analysis' | 'outline-generation' | 'global-facts' | 'content-edit' | 'expand';
export type TechnicalPlanWorkflowKind = 'technical-plan' | 'existing-plan-expansion';
export type BidAnalysisMode = 'key' | 'full' | 'custom';
export type BidAnalysisTaskStatus = 'idle' | 'running' | 'success' | 'error';
export type BidSectionMode = 'single' | 'multiple';
export type BidSectionChoice = BidSectionMode | 'auto';
export type BidSectionExtractionStatus = 'idle' | 'running' | 'success' | 'error';
export type BackgroundTaskType =
  | 'bid-section-extraction'
  | 'bid-analysis'
  | 'bid-template-extraction'
  | 'bid-template-rule-tables'
  | 'bid-template-auto-fill'
  | 'business-tables-generation'
  | 'outline-generation'
  | 'outline-node-classification'
  | 'outline-adjustment'
  | 'global-facts-generation'
  | 'global-facts-adjustment'
  | 'content-generation'
  | 'bid-document-adjustment';
export type BackgroundTaskStatus = 'running' | 'pausing' | 'paused' | 'success' | 'error';
export type ContentGenerationSectionStatus = 'idle' | 'running' | 'success' | 'error';
export type ContentTableRequirement = 'none' | 'light' | 'moderate' | 'heavy';
export type ContentImageQuantity = 0 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 100;
export type ConsistencyRepairMode = 'agent' | 'normal';
export type OriginalPlanCoverageRepairMode = 'agent' | 'normal';
export type SaveOutlineReason = 'sort' | 'edit' | 'delete' | 'add-root' | 'add-child' | 'replace';

export interface SaveOutlineRequest {
  outlineData: OutlineData;
  reason: SaveOutlineReason;
  idMap?: Record<string, string>;
  affectedNodeIds?: string[];
}

export interface ContentGenerationOptions {
  /** 正文生成框架：缺省 legacy（兼容旧流程）；v2 为 12-22 新框架适配层（实验）。 */
  contentFramework?: 'legacy' | 'v2';
  /** 配图比例档位；0 表示不启用布局分档并保持旧流程。 */
  imageQuantity: ContentImageQuantity;
  layoutCheck: boolean;
  useSingleImageLayout: boolean;
  useImageTextLayout: boolean;
  useThreeImagesLayout: boolean;
  useFourImagesLayout: boolean;
  useAiImages: boolean;
  maxAiImages: number;
  useMermaidImages: boolean;
  maxMermaidImages: number;
  useHtmlImages: boolean;
  maxHtmlImages: number;
  htmlImageTypes: string;
  tableRequirement: ContentTableRequirement;
  minimumWords?: number;
  enableConsistencyAudit: boolean;
  consistencyRepairMode: ConsistencyRepairMode;
  enableOriginalPlanCoverageAudit: boolean;
  originalPlanCoverageRepairMode: OriginalPlanCoverageRepairMode;
}

/** 服务端 Agent V2 阶段机写入 task.stats.agent_v2 的精简摘要。 */
export interface AgentV2TaskSummary {
  version?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | string;
  phase: 'planning' | 'executing' | 'validating' | 'repairing' | 'completed' | 'failed' | 'fallback' | string;
  business_stage?: string;
  attempt: number;
  repair_rounds: number;
  max_repair_rounds: number;
  diagnostic_rounds: number;
  max_diagnostic_rounds: number;
  degraded: boolean;
  fallback_reason?: string;
  issue_count: number;
  issues?: Array<{ severity?: string; message: string; path?: string }>;
  resumed_count?: number;
  stages?: Array<{
    phase: string;
    label: string;
    kind: string;
    status: string;
    duration_ms?: number;
    attempts: number;
    repairs: number;
    diagnostics: number;
    message?: string;
  }>;
  logs_count?: number;
  updated_at?: string;
  error?: string;
}

export interface BackgroundTaskState {
  task_id: string;
  type: BackgroundTaskType;
  status: BackgroundTaskStatus;
  progress: number;
  logs: string[];
  started_at: string;
  updated_at: string;
  error?: string;
  diagnostic_trace_id?: string;
  degraded?: boolean;
  reused?: boolean;
  stats?: {
    suggestions?: BidTemplateAutoFillSuggestion[];
    summary?: BidTemplateAutoFillSummary;
    warnings?: string[];
    generatedAt?: string;
    tableCount?: number;
    rowCount?: number;
    repairRounds?: number;
    unresolved?: Array<Record<string, unknown>>;
    generated?: string[];
    proposalStructureCoverage?: ProposalStructureCoverage;
    adjustment?: {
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
    };
    agent_v2?: AgentV2TaskSummary;
    content?: {
      phase: 'planning' | 'restoring' | 'generating' | 'outline-expanding' | 'expanding' | 'original-auditing' | 'auditing' | 'table-cleaning' | 'illustration-planning' | 'illustration-generating' | 'done';
      planning_total: number;
      planning_completed: number;
      generation_total: number;
      generation_completed: number;
      outline_expansion_total?: number;
      outline_expansion_completed?: number;
      outline_expansion_step_total?: number;
      outline_expansion_step_completed?: number;
      outline_expansion_round?: number;
      outline_expansion_round_total?: number;
      outline_expansion_step_label?: string;
      minimum_words?: number;
      maximum_words?: number;
      section_words?: number;
      strict_section_words?: boolean;
      current_words?: number;
      audit_group_total?: number;
      audit_group_completed?: number;
      audit_conflict_total?: number;
      audit_fix_total?: number;
      audit_fix_completed?: number;
      audit_fix_failed?: number;
      audit_repair_mode?: ConsistencyRepairMode | '';
      audit_agent_step_total?: number;
      audit_agent_step_completed?: number;
      audit_agent_step_label?: string;
      audit_agent_changed_sections?: number;
      audit_agent_failed_sections?: number;
      table_cleanup_total?: number;
      table_cleanup_completed?: number;
      table_cleanup_rewritten?: number;
      table_cleanup_skipped?: number;
      illustration_planning_step_total?: number;
      illustration_planning_step_completed?: number;
      illustration_planning_step_label?: string;
      illustration_candidate_ai?: number;
      illustration_candidate_mermaid?: number;
      illustration_candidate_html?: number;
      illustration_selected_ai?: number;
      illustration_selected_mermaid?: number;
      illustration_selected_html?: number;
      illustration_generation_total?: number;
      illustration_generation_completed?: number;
      illustration_generation_ai_total?: number;
      illustration_generation_ai_completed?: number;
      illustration_generation_mermaid_total?: number;
      illustration_generation_mermaid_completed?: number;
      illustration_generation_html_total?: number;
      illustration_generation_html_completed?: number;
      illustration_generation_step_label?: string;
      /** 原方案还原统计（已有方案扩写工作流，口径与桌面一致）。 */
      original_restoration?: {
        source_hash?: string;
        total_words?: number;
        restored_words?: number;
        rate?: number | null;
        total_images?: number;
        restored_images?: number;
        total_segments?: number;
        restored_segments?: number;
      };
    };
  };
}

export interface BidAnalysisTaskState {
  id: string;
  label: string;
  status: BidAnalysisTaskStatus;
  content: string;
  error?: string;
}

export type BidAnalysisTasks = Record<string, BidAnalysisTaskState>;

export interface GlobalFactGroupState {
  id: string;
  title: string;
  content: string;
  updated_at?: string;
}

export interface ContentGenerationSectionState {
  id: string;
  title: string;
  status: ContentGenerationSectionStatus;
  content: string;
  error?: string;
  updated_at?: string;
}

export type ContentGenerationSections = Record<string, ContentGenerationSectionState>;

export type ContentMermaidDiagramType = 'process' | 'hierarchy' | 'responsibility';
export type ContentIllustrationKind = 'ai' | 'mermaid' | 'html';
export type ContentIllustrationPlacement = 'before' | 'after';

export interface ContentGenerationPlanData {
  writing_focus?: string;
  knowledge: {
    item_ids: string[];
  };
  facts: {
    titles: string[];
  };
  table: {
    needed: boolean;
    purpose: string;
  };
  original_material?: {
    restored: boolean;
    optimized: boolean;
    source_ids: string[];
    source_titles: string[];
    source_hashes: string[];
    restored_chars: number;
    restored_at?: string;
    optimized_at?: string;
  };
}

export interface ContentGenerationPlanState {
  plan_version: number;
  plan: ContentGenerationPlanData;
  table_requirement?: 'none' | 'light' | 'moderate' | 'heavy';
  updated_at?: string;
}

export type ContentGenerationPlans = Record<string, ContentGenerationPlanState>;

export interface ContentIllustrationPlanItem {
  item_id: string;
  kind: ContentIllustrationKind;
  image_type: string;
  title: string;
  section_ids: string[];
  placement: ContentIllustrationPlacement;
  priority: number;
  generation?: {
    status: 'pending' | 'running' | 'success' | 'error';
    mode?: 'normal' | 'agent';
    code?: string;
    source_path?: string;
    asset_url?: string;
    attempts?: number;
    error?: string;
    updated_at?: string;
  };
}

export interface ContentIllustrationPlanState {
  plan_version: number;
  revision: string;
  items: ContentIllustrationPlanItem[];
  updated_at?: string;
}

export interface ContentGenerationRuntimeState {
  phase?: string;
  touched_item_ids?: string[];
  outline_expansion_completed?: number;
  expansion_cycle_item_ids?: string[];
  expansion_attempted_item_ids?: string[];
  expansion_cycle_start_words?: number;
  target_item_id?: string;
  regenerate_requirement?: string;
  updated_at?: string;
}

export interface TechnicalPlanTenderFile {
  fileName: string;
  markdownPath: string;
  markdownChars: number;
  contentHash: string;
  originalMarkdownPath?: string;
  originalMarkdownChars?: number;
  originalContentHash?: string;
  parserLabel?: string;
  importedAt?: string;
  selectedSectionId?: string;
  selectedSectionTitle?: string;
  updatedAt: string;
}

export interface TechnicalPlanTenderSourceFile {
  id: string;
  fileName: string;
  markdownPath: string;
  markdownChars: number;
  contentHash: string;
  parserLabel?: string;
  importedAt?: string;
  updatedAt: string;
}

export interface TechnicalPlanPricedBoqFile {
  fileName: string;
  markdownPath: string;
  markdownChars: number;
  contentHash: string;
  parserLabel?: string;
  importedAt?: string;
  sourcePath?: string;
  sourceKind?: 'pdf' | 'docx';
}

export interface TechnicalPlanOriginalPlanFile {
  fileName: string;
  markdownPath: string;
  markdownChars: number;
  contentHash: string;
  parserLabel?: string;
  importedAt?: string;
  updatedAt: string;
}

export interface BidSectionLineRange {
  startLine: number;
  endLine: number;
  reason?: string;
}

export interface DetectedBidSection {
  id: string;
  index: number;
  unit: string;
  title: string;
  headLine: string;
  description: string;
  includeRanges?: BidSectionLineRange[];
  evidence?: string[];
}

export interface TechnicalPlanState {
  workflowKind: TechnicalPlanWorkflowKind;
  step: TechnicalPlanStep;
  tenderFile: TechnicalPlanTenderFile | null;
  tenderFiles: TechnicalPlanTenderSourceFile[];
  pricedBoqFile?: TechnicalPlanPricedBoqFile | null;
  originalPlanFile: TechnicalPlanOriginalPlanFile | null;
  projectOverview: string;
  techRequirements: string;
  bidAnalysisMode: BidAnalysisMode;
  bidAnalysisSelectedTaskIds: string[];
  bidAnalysisTasks: BidAnalysisTasks;
  bidAnalysisProgress: number;
  bidSectionMode: BidSectionMode;
  bidSectionAutoEnabled: boolean;
  bidSectionAutoMode: BidSectionMode | null;
  bidSections: DetectedBidSection[];
  bidSectionExtractionStatus: BidSectionExtractionStatus;
  bidSectionExtractionError?: string;
  outlineMode: OutlineMode;
  outlineExpansionMode: OutlineExpansionMode;
  outlineWordControlOptions?: OutlineWordControlOptions;
  outlineWordControlSnapshot?: Record<string, unknown>;
  mirrorProcurementEnabled?: boolean;
  referenceKnowledgeDocumentIds: string[];
  bidSectionExtractionTask?: BackgroundTaskState;
  bidAnalysisTask?: BackgroundTaskState;
  bidTemplateExtractionTask?: BackgroundTaskState;
  bidTemplateRuleTablesTask?: BackgroundTaskState;
  bidTemplateAutoFillTask?: BackgroundTaskState;
  businessTablesGenerationTask?: BackgroundTaskState;
  outlineGenerationTask?: BackgroundTaskState;
  outlineNodeClassificationTask?: BackgroundTaskState;
  outlineAdjustmentTask?: BackgroundTaskState;
  globalFactsTask?: BackgroundTaskState;
  globalFactsAdjustmentTask?: BackgroundTaskState;
  globalFacts: GlobalFactGroupState[];
  contentGenerationTask?: BackgroundTaskState;
  bidDocumentAdjustmentTask?: BackgroundTaskState;
  documentAdjustmentEnabled?: boolean;
  contentGenerationOptions?: ContentGenerationOptions;
  contentGenerationSections: ContentGenerationSections;
  contentGenerationPlans: ContentGenerationPlans;
  contentIllustrationPlan?: ContentIllustrationPlanState;
  contentGenerationRuntime?: ContentGenerationRuntimeState;
  outlineData: OutlineData | null;
  exportTemplateId?: string;
  darkBidMode?: 'bright' | 'dark' | null;
  darkBidSourceHash?: string | null;
}
