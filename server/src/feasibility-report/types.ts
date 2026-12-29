// 可行性研究报告模块类型（Web 版，项目工作区 JSON 持久化）。
// 字段命名对齐桌面 client/src/features/feasibility-report/types.ts，便于前端直接复用。

export type FeasibilityReportStep = 'materials' | 'sources' | 'analysis' | 'outline' | 'parameters' | 'content';
export type FeasibilityProjectType = 'government' | 'enterprise';
export type FeasibilityOutlineTemplate =
  | 'government'
  | 'enterprise'
  | 'industrial'
  | 'hi_tech'
  | 'infrastructure'
  | 'eco_environmental'
  | 'commercial_realestate';

export type FeasibilityTaskType =
  | 'feasibility-analysis'
  | 'feasibility-outline'
  | 'feasibility-outline-adjustment'
  | 'feasibility-parameters'
  | 'feasibility-content'
  | 'feasibility-human-writing';

export type FeasibilityTaskStatus = 'running' | 'pausing' | 'paused' | 'success' | 'error';

export type FeasibilityTaskField =
  | 'analysisTask'
  | 'outlineTask'
  | 'outlineAdjustmentTask'
  | 'parametersTask'
  | 'contentTask'
  | 'humanWritingTask';

export type FeasibilityOutlineSaveReason = 'sort' | 'edit' | 'delete' | 'add-root' | 'add-child' | 'replace';

export interface FeasibilityProjectInfo {
  projectName: string;
  projectType: FeasibilityProjectType;
  industry: string;
  constructionUnit: string;
  location: string;
  constructionContent: string;
  constructionPeriodYears: string;
  operationPeriodYears: string;
  totalInvestment: string;
  fundingSource: string;
}

export interface FeasibilitySourceFile {
  id: string;
  fileName: string;
  markdownPath: string;
  markdownChars: number;
  contentHash: string;
  parserLabel: string | null;
  importedAt: string;
}

export interface FeasibilityTaskState {
  task_id: string;
  type: FeasibilityTaskType;
  status: FeasibilityTaskStatus;
  progress: number;
  logs: string[];
  started_at: string;
  updated_at: string;
  error?: string;
  stats?: unknown;
  pause_requested?: boolean;
}

export interface FeasibilityOutlineItem {
  id: string;
  title: string;
  description: string;
  knowledge_item_ids?: string[];
  content?: string;
  children?: FeasibilityOutlineItem[];
}

export interface FeasibilityOutlineData {
  outline: FeasibilityOutlineItem[];
  project_name?: string;
  project_overview?: string;
}

export interface FeasibilityReportState {
  step: FeasibilityReportStep;
  projectInfo: FeasibilityProjectInfo;
  sourceFiles: FeasibilitySourceFile[];
  analysisMarkdown: string;
  outlineTemplate: FeasibilityOutlineTemplate;
  targetWords: number;
  referenceDocumentIds: string[];
  keyParametersMarkdown: string;
  outlineData: FeasibilityOutlineData | null;
  analysisTask?: FeasibilityTaskState;
  outlineTask?: FeasibilityTaskState;
  outlineAdjustmentTask?: FeasibilityTaskState;
  parametersTask?: FeasibilityTaskState;
  contentTask?: FeasibilityTaskState;
  humanWritingTask?: FeasibilityTaskState;
}

export interface FeasibilityParsedSource {
  fileName: string;
  markdown: string;
  chars?: number;
  hash?: string;
  parserLabel?: string;
}

export interface FeasibilityTaskEvent {
  field: FeasibilityTaskField;
  task: FeasibilityTaskState;
  state: FeasibilityReportState;
}

export const FEASIBILITY_STEPS: FeasibilityReportStep[] = ['materials', 'sources', 'analysis', 'outline', 'parameters', 'content'];

export const FEASIBILITY_OUTLINE_TEMPLATES: FeasibilityOutlineTemplate[] = [
  'government',
  'enterprise',
  'industrial',
  'hi_tech',
  'infrastructure',
  'eco_environmental',
  'commercial_realestate',
];

export const TASK_FIELD_TYPES: Record<FeasibilityTaskField, FeasibilityTaskType> = {
  analysisTask: 'feasibility-analysis',
  outlineTask: 'feasibility-outline',
  outlineAdjustmentTask: 'feasibility-outline-adjustment',
  parametersTask: 'feasibility-parameters',
  contentTask: 'feasibility-content',
  humanWritingTask: 'feasibility-human-writing',
};

export const TASK_TYPE_FIELDS: Record<FeasibilityTaskType, FeasibilityTaskField> = {
  'feasibility-analysis': 'analysisTask',
  'feasibility-outline': 'outlineTask',
  'feasibility-outline-adjustment': 'outlineAdjustmentTask',
  'feasibility-parameters': 'parametersTask',
  'feasibility-content': 'contentTask',
  'feasibility-human-writing': 'humanWritingTask',
};

export const TASK_FIELDS: FeasibilityTaskField[] = [
  'analysisTask',
  'outlineTask',
  'outlineAdjustmentTask',
  'parametersTask',
  'contentTask',
  'humanWritingTask',
];

export const EMPTY_PROJECT_INFO: FeasibilityProjectInfo = Object.freeze({
  projectName: '',
  projectType: 'government',
  industry: '',
  constructionUnit: '',
  location: '',
  constructionContent: '',
  constructionPeriodYears: '2',
  operationPeriodYears: '20',
  totalInvestment: '',
  fundingSource: '',
});

export const TASK_FIELD_LABELS: Record<FeasibilityTaskField, string> = {
  analysisTask: '资料分析',
  outlineTask: '目录生成',
  outlineAdjustmentTask: '目录调整',
  parametersTask: '关键参数',
  contentTask: '正文生成',
  humanWritingTask: '自然化审校',
};
