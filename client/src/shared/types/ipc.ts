import type { AiHttpErrorPayload, ChatCompletionRequest, JsonCompletionRequest } from './ai';
import type { DuplicateCheckWorkspaceState, FileSelectionResult } from './bid';
import type { ClientConfig, ConfigSaveResult, ImageModelTestResult, ModelListResult, UpdateChannel } from './config';
import type { KnowledgeAnalysisSnapshot, KnowledgeBaseEvent, KnowledgeBaseIndex, KnowledgeBaseIndexMutationResult, KnowledgeBaseMigrationResult, KnowledgeBaseMigrationStatus, KnowledgeBaseMutationResult, KnowledgeBaseRetryDocumentResult, KnowledgeBaseSearchPage, KnowledgeBaseSearchRequest, KnowledgeBaseStartMatchingResult, KnowledgeBaseUploadResult, KnowledgeDocument, KnowledgeFolder, KnowledgeImage, KnowledgeImageMutationResult, KnowledgeImagePatch, KnowledgeImageUploadMeta, KnowledgeItem } from '../../features/knowledge-base/types';
import type { RejectionCheckWorkspaceState, RejectionDocumentRole } from '../../features/rejection-check/types';
import type { BidAnalysisMode, BidAnalysisTaskState, BidSectionMode, ContentGenerationOptions, ContentGenerationPlanState, ContentGenerationRuntimeState, ContentGenerationSectionState, DetectedBidSection, GlobalFactGroupState, SaveOutlineRequest, TechnicalPlanState, TechnicalPlanStep, TechnicalPlanWorkflowKind } from '../../features/technical-plan/types';
import type { ExportFormatConfig, ExportTemplateRecord } from './exportFormat';
import type { OutlineData, OutlineExpansionMode, OutlineMode } from './outline';
import type { BidTemplateAssetImage, BidTemplateAttachment, BidTemplateEvidenceBinding, BidTemplateExtractResult, BidTemplateLayout, BidTemplateLayoutCheckReport, BidTemplateRuleTableFill, BidTemplateRuleTablesGenerateResult, BidTemplateState, OriginalPlanRestorationResult } from '../api/technical-plan';

export interface StartBidAnalysisResult {
  phase: 'waiting-selection' | 'preparing' | 'analysis-started';
  taskId?: string;
}

export interface TaskEvent<TState = unknown, TRejectionCheckState = unknown, TDuplicateCheckState = unknown> {
  task: unknown;
  technicalPlan?: TState;
  technicalPlanPatch?: Partial<TechnicalPlanState>;
  bidItem?: BidAnalysisTaskState;
  outlineData?: OutlineData | null;
  contentSection?: ContentGenerationSectionState;
  contentPlan?: { nodeId: string; value: ContentGenerationPlanState | null };
  contentRuntime?: ContentGenerationRuntimeState;
  rejectionCheck?: TRejectionCheckState;
  duplicateCheck?: TDuplicateCheckState;
}

export interface WordExportProgressEvent {
  requestId?: string;
  phase: 'running' | 'success' | 'error' | 'canceled';
  progress: number;
  message: string;
  warnings?: string[];
}

export interface WordExportResult {
  success: boolean;
  canceled?: boolean;
  path?: string;
  message?: string;
  warnings?: string[];
}

export interface RequiredOnlineServiceStatus {
  id: 'html-to-image' | 'mermaid-to-image';
  label: string;
  domain: string;
  available: boolean;
  checked: boolean;
}

export interface RequiredOnlineServicesStatus {
  checked: boolean;
  services: RequiredOnlineServiceStatus[];
  unavailableServices: RequiredOnlineServiceStatus[];
}

export interface DeveloperTextTokenStats {
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cache_ratio: number;
}

export interface DeveloperExpansionReplaceTestPayload {
  sectionId: string;
  sectionTitle: string;
  sectionDescription?: string;
  content: string;
  selectedText: string;
}

export interface DeveloperExpansionReplacePatch {
  operation: string;
  anchor?: string;
  target_text?: string;
  content: string;
}

export type DeveloperExpansionReplaceTestStatus = 'replace-success' | 'blocked';

export interface DeveloperExpansionReplaceTestDiagnostics {
  status: DeveloperExpansionReplaceTestStatus;
  matchStrategy: string;
  matchStart: number;
  matchEnd: number;
  matchedText: string;
  targetTextMatched: boolean;
  targetTextKey: string;
  candidateCount: number;
  contentOccurrencesBefore: number;
  contentOccurrencesAfter: number;
  charsBefore: number;
  charsAfter: number;
  deltaChars: number;
  error: string;
}

export interface DeveloperExpansionReplaceTestResult {
  success: boolean;
  status: DeveloperExpansionReplaceTestStatus;
  sectionId: string;
  sectionTitle: string;
  rawPatch: DeveloperExpansionReplacePatch;
  appliedPatch: DeveloperExpansionReplacePatch;
  diagnostics: DeveloperExpansionReplaceTestDiagnostics;
  applyError?: string;
  originalContent: string;
  selectedText: string;
  nextContent: string;
}

export interface LatestReleaseInfo {
  version: string;
  name: string;
  body: string;
  published_at: string;
  html_url: string;
  download_url?: string;
  channel?: UpdateChannel;
}

export interface UpdateCheckResult {
  enabled: boolean;
  updateAvailable: boolean;
  version?: string;
  downloaded?: boolean;
  failed?: boolean;
  message?: string;
  channel?: UpdateChannel;
}

export interface UpdateInstallResult {
  success: boolean;
  message?: string;
}

export interface GpuHardwareAccelerationStatus {
  configured: boolean;
  enabled: boolean;
  currentEnabled: boolean;
  trial: boolean;
  forcedDisabled: boolean;
}

export type WorkspaceDatabasePhase = 'checking' | 'repairing' | 'backing-up' | 'upgrading' | 'ready' | 'error';

export interface WorkspaceDatabaseStatus {
  phase: WorkspaceDatabasePhase;
  ready: boolean;
  message: string;
  updatedAt?: string;
  currentVersion?: number;
  targetVersion?: number;
  migrationVersion?: number;
  migrationDescription?: string;
}

export type AgentSelfCheckStepStatus = 'pending' | 'running' | 'success' | 'error';
export type AgentSelfCheckStatus = 'normal' | 'error' | 'busy';

export type AgentRuntimePhase = 'stopped' | 'starting' | 'idle' | 'running' | 'aborting' | 'unhealthy' | 'restarting' | 'closing';

export interface AgentRuntimeActiveTask {
  task_id: string;
  title: string;
  stage: string;
  progress_text: string;
  started_at: string;
  last_activity_at: string;
  last_progress_at?: string;
  elapsed_seconds: number;
  idle_seconds: number;
}

export type LicenseStatusValue = 'missing' | 'active' | 'expired' | 'invalid' | 'invalidated' | 'machine_mismatch' | 'refresh_failed' | 'debug_disabled';

export interface LicenseRuntimeStatus {
  status: LicenseStatusValue | string;
  plan: 'free' | 'personal_premium' | 'enterprise_premium' | string;
  expiresAt: string;
  licenseExpiresAt: string;
  licenseStatus: string;
  activationMode: 'online' | 'offline' | 'debug_disabled' | string;
  sourceTrusted: boolean;
  sourceTrustedText: string;
  untrustedReason: string;
  machineFingerprintHash: string;
  fingerprintVersion: string;
  buildTrusted: boolean;
  buildChanged: boolean;
  buildId: string;
  keyId: string;
  lastCheckedAt: string;
  refreshError?: string;
  config: {
    freeLicenseDays: number;
    expirePopupEnabled: boolean;
    expirePopupDismissible: boolean;
  };
}

export interface LicenseOfflineActivationResult {
  success: boolean;
  canceled?: boolean;
  message: string;
  status: LicenseRuntimeStatus;
}

export interface AgentRuntimeStatus {
  phase: AgentRuntimePhase;
  healthy: boolean;
  message: string;
  updated_at: string;
  last_health_at?: string;
  last_health_error?: string;
  restart_pending?: boolean;
  restart_pending_reason?: string;
  active_task?: AgentRuntimeActiveTask | null;
  queued_count?: number;
  queued_tasks?: Array<{
    task_id: string;
    title: string;
    queued_at: string;
    position: number;
  }>;
  proxy?: {
    active: number;
    queued: number;
    limit: number;
  };
  opencode?: {
    pid: number;
    base_url?: string;
    port?: number;
    last_exit_code?: number | null;
    last_exit_signal?: string;
  };
}

export interface AgentRunFile {
  path: string;
  content: string;
}

export interface AgentRunPayload {
  task_id?: string;
  title?: string;
  task?: string;
  prompt?: string;
  output_file?: string;
  files?: AgentRunFile[];
  timeout_ms?: number;
  max_retries?: number;
  agent?: string;
}

export interface AgentRetryAttempt {
  attempt: number;
  at: string;
  error: string;
  output_chars: number;
}

export interface AgentRunResult {
  success: boolean;
  status?: 'busy' | string;
  skipped?: boolean;
  message?: string;
  task_id?: string;
  title?: string;
  workspace_dir?: string;
  runtime_workspace_dir?: string;
  runtime_root?: string;
  output_file?: string;
  output_content?: string;
  assistant_text?: string;
  diff?: unknown[];
  session_id?: string;
  retry_count?: number;
  retry_attempts?: AgentRetryAttempt[];
  validation_result?: unknown;
  active_task?: AgentRuntimeActiveTask | null;
  opencode_request_log?: unknown[];
  opencode_stderr_tail?: string;
  opencode_stdout_tail?: string;
}

export interface AgentSelfCheckStep {
  id: string;
  label: string;
  status: AgentSelfCheckStepStatus;
  message?: string;
  updated_at?: string;
}

export type AgentToolCheckStatus = 'success' | 'warning' | 'error';

export interface AgentToolCheckResult {
  id: string;
  label: string;
  command: string;
  type: 'bundled' | 'shim' | string;
  critical?: boolean;
  status: AgentToolCheckStatus;
  message: string;
  expected_path?: string;
  resolved_type?: string;
  resolved_source?: string;
  exit_code?: number;
  duration_ms?: number;
  stdout?: string;
  stderr?: string;
}

export interface AgentSelfCheckDiagnostics {
  name?: string;
  message?: string;
  stage?: string;
  stack?: string;
  agent_task_id?: string;
  agent_title?: string;
  agent_workspace_dir?: string;
  agent_runtime_root?: string;
  agent_output_file?: string;
  agent_output_path?: string;
  agent_partial_output_chars?: number;
  agent_partial_output?: string;
  opencode_binary_path?: string;
  opencode_base_url?: string;
  opencode_port?: number;
  opencode_exit_code?: number | null;
  opencode_exit_signal?: string;
  opencode_spawn_error?: string;
  opencode_last_health_error?: string;
  opencode_last_health_cause?: string;
  opencode_stdout_tail?: string;
  opencode_stderr_tail?: string;
  opencode_request_log?: unknown[];
}

export interface AgentSelfCheckEnvironmentSnapshot {
  app?: Record<string, unknown>;
  process?: Record<string, unknown>;
  paths?: Record<string, unknown>;
  opencode?: Record<string, unknown>;
  text_model?: Record<string, unknown>;
}

export interface AgentSelfCheckResult {
  success: boolean;
  status: AgentSelfCheckStatus;
  message: string;
  checked_at: string;
  duration_ms: number;
  log_dir: string;
  log_file: string;
  runtime_root: string;
  workspace_dir: string;
  output_file: string;
  output_path: string;
  output_content?: string;
  opencode_binary_path: string;
  conclusion?: string;
  model_config?: Record<string, unknown>;
  environment?: AgentSelfCheckEnvironmentSnapshot | null;
  direct_model_test?: Record<string, unknown> | null;
  tool_check_summary?: string;
  tool_check_environment?: Record<string, unknown> | null;
  tool_checks?: AgentToolCheckResult[];
  opencode_request_log?: unknown[];
  proxy_diagnostics?: { events: unknown[] };
  workspace_snapshot?: Record<string, unknown> | null;
  agent_result?: Record<string, unknown>;
  steps: AgentSelfCheckStep[];
  diagnostics?: AgentSelfCheckDiagnostics;
  error?: AgentSelfCheckDiagnostics;
  detail_text: string;
  runtime_status?: AgentRuntimeStatus;
}

export interface AgentSelfCheckReportExportResult {
  success: boolean;
  canceled?: boolean;
  path?: string;
  message: string;
}

export interface YibiaoBridge {
  appName: string;
  platform: string;
  getVersion: () => Promise<string>;
  getGpuHardwareAccelerationStatus: () => Promise<GpuHardwareAccelerationStatus>;
  saveGpuHardwareAccelerationPreference: (enabled: boolean) => Promise<ConfigSaveResult & { enabled: boolean; configured: boolean; restartRequired: boolean }>;
  startGpuHardwareAccelerationTrial: () => Promise<{ success: boolean }>;
  relaunchWithGpuHardwareAccelerationDisabled: () => Promise<{ success: boolean }>;
  requiredOnlineServices: {
    getStatus: () => Promise<RequiredOnlineServicesStatus>;
  };
  getLatestVersion: () => Promise<LatestReleaseInfo>;
  getUpdateDownloadUrl: () => Promise<string>;
  openExternal: (url: string) => Promise<{ success: boolean; message?: string }>;
  checkUpdate: () => Promise<UpdateCheckResult>;
  startUpdate: () => Promise<UpdateCheckResult>;
  quitAndInstall: () => Promise<UpdateInstallResult>;
  onUpdateProgress: (callback: (event: { percent: number }) => void) => () => void;
  onUpdateDownloaded: (callback: (event: { version: string }) => void) => () => void;
  onUpdateError: (callback: (event: { message: string }) => void) => () => void;
  database: {
    getStatus: () => Promise<WorkspaceDatabaseStatus>;
    onStatus: (callback: (status: WorkspaceDatabaseStatus) => void) => () => void;
  };
  config: {
    load: () => Promise<ClientConfig>;
    save: (config: ClientConfig) => Promise<ConfigSaveResult>;
    savePlatform: (config: ClientConfig) => Promise<ConfigSaveResult>;
    saveUser: (patch: Partial<ClientConfig>) => Promise<ConfigSaveResult>;
    listModels: (config?: ClientConfig) => Promise<ModelListResult>;
    openConfigFolder: () => Promise<{ success: boolean; path: string }>;
  };
  license: {
    getStatus: () => Promise<LicenseRuntimeStatus>;
    refresh: () => Promise<LicenseRuntimeStatus>;
    importOfflineFile: () => Promise<LicenseOfflineActivationResult>;
    activateOfflineCode: (code: string) => Promise<LicenseOfflineActivationResult>;
  };
  ai: {
    chat: (request: ChatCompletionRequest) => Promise<string>;
    requestJson: <TResult = unknown>(request: JsonCompletionRequest) => Promise<TResult>;
    testImageModel: (config: ClientConfig) => Promise<ImageModelTestResult>;
    onHttpError: (callback: (event: AiHttpErrorPayload) => void) => () => void;
  };
  agent: {
    run: (payload: AgentRunPayload) => Promise<AgentRunResult>;
    selfCheck: () => Promise<AgentSelfCheckResult>;
    exportSelfCheckReport: (payload: AgentSelfCheckResult) => Promise<AgentSelfCheckReportExportResult>;
    getStatus: () => Promise<AgentRuntimeStatus>;
    restart: (reason?: string) => Promise<AgentRuntimeStatus>;
    onStatus: (callback: (status: AgentRuntimeStatus) => void) => () => void;
  };
  developerTokenStats: {
    openWindow: () => Promise<{ success: boolean }>;
    get: () => Promise<DeveloperTextTokenStats>;
    reset: () => Promise<DeveloperTextTokenStats>;
    onChanged: (callback: (stats: DeveloperTextTokenStats) => void) => () => void;
  };
  developerExpansionReplaceTest: {
    run: (payload: DeveloperExpansionReplaceTestPayload) => Promise<DeveloperExpansionReplaceTestResult>;
  };
  file: {
    selectDuplicateCheckFiles: (options?: { multiple?: boolean }) => Promise<FileSelectionResult>;
  };
  knowledgeBase: {
    getMigrationStatus: () => Promise<KnowledgeBaseMigrationStatus>;
    migrateLegacy: () => Promise<KnowledgeBaseMigrationResult>;
    list: () => Promise<KnowledgeBaseIndex>;
    createFolder: (name: string) => Promise<KnowledgeFolder>;
    renameFolder: (folderId: string, name: string) => Promise<KnowledgeFolder>;
    reorderFolder: (draggedFolderId: string, targetFolderId: string, position: 'before' | 'after') => Promise<KnowledgeBaseIndexMutationResult>;
    deleteFolder: (folderId: string) => Promise<KnowledgeBaseMutationResult>;
    deleteDocument: (documentId: string) => Promise<KnowledgeBaseMutationResult>;
    moveDocument: (documentId: string, targetFolderId: string, targetDocumentId?: string | null, position?: 'before' | 'after') => Promise<KnowledgeBaseIndexMutationResult>;
    uploadDocuments: (folderId: string) => Promise<KnowledgeBaseUploadResult>;
    retryDocument: (documentId: string) => Promise<KnowledgeBaseRetryDocumentResult>;
    startMatching: (documentId: string, batchSize: number) => Promise<KnowledgeBaseStartMatchingResult>;
    readMarkdown: (documentId: string) => Promise<string>;
    readItems: (documentId: string) => Promise<KnowledgeItem[]>;
    readAnalysis: (documentId: string) => Promise<KnowledgeAnalysisSnapshot>;
    search: (request: KnowledgeBaseSearchRequest) => Promise<KnowledgeBaseSearchPage>;
    onEvent: (callback: (event: KnowledgeBaseEvent) => void) => () => void;
  };
  /** 图片知识库（全公司共享，与文档知识库同一 knowledge-base 模块门禁） */
  knowledgeImage: {
    listFolders: () => Promise<KnowledgeFolder[]>;
    createFolder: (name: string) => Promise<KnowledgeFolder>;
    renameFolder: (folderId: string, name: string) => Promise<KnowledgeFolder>;
    deleteFolder: (folderId: string) => Promise<KnowledgeBaseMutationResult>;
    list: (folderId: string) => Promise<KnowledgeImage[]>;
    search: (keyword: string) => Promise<KnowledgeImage[]>;
    create: (folderId: string, file: File, meta?: KnowledgeImageUploadMeta) => Promise<KnowledgeImage>;
    update: (imageId: string, patch: KnowledgeImagePatch) => Promise<KnowledgeImage>;
    remove: (imageId: string) => Promise<KnowledgeImageMutationResult>;
    getDataUrl: (imageId: string) => Promise<string>;
    getThumbnailUrl: (imageId: string) => Promise<string>;
  };
  technicalPlan: {
    loadState: () => Promise<TechnicalPlanState>;
    importTenderDocument: () => Promise<{
      success: boolean;
      message?: string;
      state?: TechnicalPlanState;
      markdown?: string;
      fileName?: string;
      parserLabel?: string | null;
    }>;
    importOriginalPlanDocument: () => Promise<{
      success: boolean;
      message?: string;
      state?: TechnicalPlanState;
      markdown?: string;
    }>;
    removeTenderDocument: (sourceId: string) => Promise<{ success: boolean; message?: string; state: TechnicalPlanState; markdown: string }>;
    removeOriginalPlanDocument: () => Promise<{ success: boolean; message?: string; state: TechnicalPlanState }>;
    importPricedBoqDocument: () => Promise<{ success: boolean; message?: string; state: TechnicalPlanState; markdown?: string }>;
    removePricedBoqDocument: () => Promise<{ success: boolean; message?: string; state: TechnicalPlanState }>;
    checkBidSections: () => Promise<{ hasMultiple: boolean; totalDeclared?: number | null }>;
    selectBidSection: (selectedSection: DetectedBidSection) => Promise<{ success: boolean; message?: string; state: TechnicalPlanState; markdown: string }>;
    readTenderMarkdown: () => Promise<string>;
    readTenderSourceMarkdown: (sourceId: string) => Promise<string>;
    readOriginalPlanMarkdown: () => Promise<string>;
    readPricedBoqMarkdown: () => Promise<string>;
    getOriginalPlanRestoration: () => Promise<OriginalPlanRestorationResult>;
    updateStep: (step: TechnicalPlanStep) => Promise<TechnicalPlanState>;
    setWorkflowKind: (workflowKind: TechnicalPlanWorkflowKind) => Promise<TechnicalPlanState>;
    switchWorkflowKind: (workflowKind: TechnicalPlanWorkflowKind) => Promise<TechnicalPlanState>;
    saveBidAnalysisConfig: (payload: { mode: BidAnalysisMode; selectedTaskIds: string[]; bidSectionMode?: BidSectionMode; bidSectionAutoEnabled?: boolean }) => Promise<TechnicalPlanState>;
    saveOutlineConfig: (payload: { referenceKnowledgeDocumentIds: string[]; outlineMode?: OutlineMode; outlineExpansionMode?: OutlineExpansionMode; mirrorProcurementEnabled?: boolean; outlineWordControlOptions?: unknown }) => Promise<TechnicalPlanState>;
    saveOutline: (payload: SaveOutlineRequest) => Promise<TechnicalPlanState>;
    saveGlobalFacts: (globalFacts: GlobalFactGroupState[]) => Promise<TechnicalPlanState>;
    saveContentGenerationOptions: (options: ContentGenerationOptions) => Promise<TechnicalPlanState>;
    saveChapterContent: (payload: { nodeId: string; content: string }) => Promise<TechnicalPlanState>;
    enableDocumentAdjustment: () => Promise<TechnicalPlanState>;
    disableDocumentAdjustment: () => Promise<TechnicalPlanState>;
    getLatestExportFailure: () => Promise<{ ok: boolean; failure: { id: string; at: string; errors: Array<{ message: string; code?: string; stack?: string }>; snapshot: Record<string, unknown>; details: Record<string, unknown>; dir?: string } | null }>;
    clear: () => Promise<{ success: boolean; message?: string; state: TechnicalPlanState }>;
    getBidTemplate: () => Promise<BidTemplateState>;
    extractBidTemplate: (sourceSelections?: Record<string, string>) => Promise<BidTemplateExtractResult>;
    saveBidTemplateFields: (values: unknown[], ruleTables?: BidTemplateRuleTableFill[]) => Promise<{ ok: boolean; filled: boolean; fieldCount: number; warnings?: string[] }>;
    getBidTemplateLayout: () => Promise<{ ok: boolean; layout: BidTemplateLayout }>;
    checkBidTemplateLayout: () => Promise<{ ok: boolean; report: BidTemplateLayoutCheckReport }>;
    getBidTemplateAttachments: () => Promise<{ ok: boolean; attachments: BidTemplateAttachment[] }>;
    uploadBidTemplateAttachment: (file: File) => Promise<{ ok: boolean; attachment: BidTemplateAttachment }>;
    uploadBidTemplateAttachments: (files: File[]) => Promise<{ ok: boolean; attachment?: BidTemplateAttachment; attachments: BidTemplateAttachment[] }>;
    getBidTemplateAssetImages: () => Promise<{ ok: boolean; images: BidTemplateAssetImage[] }>;
    importBidTemplateAttachmentFromAsset: (payload: { library: string; itemId: string; fileId: string; certId?: string; fieldId?: string }) => Promise<{ ok: boolean; attachment: BidTemplateAttachment; binding?: BidTemplateEvidenceBinding }>;
    getBidTemplateEvidence: () => Promise<{ ok: boolean; bindings: BidTemplateEvidenceBinding[]; credentialFactsSections: string[] }>;
    generateBidTemplateRuleTables: () => Promise<BidTemplateRuleTablesGenerateResult>;
    generateBusinessTables: (payload?: { itemId?: string; itemIds?: string[] }) => Promise<{ ok: boolean; generated: Array<{ id: string; title: string; contentMode: string; content: string }>; warnings: string[]; state: TechnicalPlanState }>;
  };
  duplicateCheck: {
    loadState: () => Promise<DuplicateCheckWorkspaceState>;
    saveFiles: (payload: Pick<DuplicateCheckWorkspaceState, 'tenderFile' | 'tenderFiles' | 'bidFiles'> & Partial<Pick<DuplicateCheckWorkspaceState, 'step' | 'activeAnalysisTab'>>) => Promise<DuplicateCheckWorkspaceState>;
    saveUiState: (payload: Partial<Pick<DuplicateCheckWorkspaceState, 'step' | 'activeAnalysisTab'>>) => Promise<DuplicateCheckWorkspaceState>;
    updateState: (partial: Partial<DuplicateCheckWorkspaceState>) => Promise<DuplicateCheckWorkspaceState>;
    clear: () => Promise<{ success: boolean; message?: string; state: DuplicateCheckWorkspaceState }>;
    exportExcel: (request: { signature: string }) => Promise<{ blob: Blob; fileName: string }>;
  };
  rejectionCheck: {
    loadState: () => Promise<RejectionCheckWorkspaceState>;
    importDocument: (role: RejectionDocumentRole) => Promise<{ success: boolean; message?: string; state: RejectionCheckWorkspaceState }>;
    importTenderFromTechnicalPlan: () => Promise<{ success: boolean; message?: string; state: RejectionCheckWorkspaceState }>;
    removeDocument: (role: RejectionDocumentRole, documentId?: string) => Promise<RejectionCheckWorkspaceState>;
    saveUiState: (payload: Partial<Pick<RejectionCheckWorkspaceState, 'step' | 'activeDocumentTab' | 'activeResultTab' | 'activeCheckResultTab' | 'customCheckItems' | 'checkOptions'>>) => Promise<RejectionCheckWorkspaceState>;
    updateState: (partial: Partial<RejectionCheckWorkspaceState>) => Promise<RejectionCheckWorkspaceState>;
    clear: () => Promise<{ success: boolean; message?: string; state: RejectionCheckWorkspaceState }>;
    exportExcel: (request: { rejectionInputSignature: string; bidSignature: string }) => Promise<{ blob: Blob; fileName: string }>;
  };
  templates: {
    list: () => Promise<ExportTemplateRecord[]>;
    get: (templateId: string) => Promise<ExportTemplateRecord | null>;
    create: (config: ExportFormatConfig, isShared?: boolean) => Promise<ExportTemplateRecord>;
    update: (templateId: string, config: ExportFormatConfig) => Promise<ExportTemplateRecord>;
    delete: (templateId: string) => Promise<{ success: boolean; message: string }>;
    setShared: (templateId: string, isShared: boolean) => Promise<ExportTemplateRecord>;
    duplicate: (templateId: string) => Promise<ExportTemplateRecord>;
    renderPreview?: (html: string, exportFormat: Record<string, unknown>, signal?: AbortSignal) => Promise<{ bytes: Uint8Array; key: string; engine?: string; fallback?: string }>;
  };
  tasks: {
    startBidSectionExtraction: (payload?: unknown) => Promise<unknown>;
    startBidAnalysis: (payload: unknown) => Promise<StartBidAnalysisResult>;
    cancelPendingBidAnalysis: () => Promise<{ success: boolean }>;
    startOutlineGeneration: (payload: unknown) => Promise<unknown>;
    startOutlineNodeClassification: (payload?: unknown) => Promise<unknown>;
    startGlobalFactsGeneration: (payload: unknown) => Promise<unknown>;
    startBidTemplateExtraction: (payload?: unknown) => Promise<unknown>;
    startBidTemplateRuleTables: (payload?: unknown) => Promise<unknown>;
    startBidTemplateAutoFill: (payload?: unknown) => Promise<unknown>;
    startBusinessTablesGeneration: (payload?: unknown) => Promise<unknown>;
    startOutlineAdjustment: (payload?: unknown) => Promise<unknown>;
    startGlobalFactsAdjustment: (payload?: unknown) => Promise<unknown>;
    startContentGeneration: (payload: unknown) => Promise<unknown>;
    startBidDocumentAdjustment: (payload?: unknown) => Promise<unknown>;
    resetContentGeneration: () => Promise<unknown>;
    pauseContentGeneration: () => Promise<unknown>;
    cancelTask: (type?: string, reason?: string) => Promise<unknown>;
    startRejectionItemsExtraction: (payload: unknown) => Promise<unknown>;
    startRejectionCheck: (payload: unknown) => Promise<unknown>;
    startDuplicateAnalysis: (payload: unknown) => Promise<unknown>;
    getActiveTasks: () => Promise<unknown[]>;
    onTaskEvent: <TState = unknown, TRejectionCheckState = unknown, TDuplicateCheckState = unknown>(callback: (event: TaskEvent<TState, TRejectionCheckState, TDuplicateCheckState>) => void) => () => void;
  };
  export: {
    exportWord: (payload: unknown) => Promise<WordExportResult>;
    openFile: (filePath: string) => Promise<{ success: boolean }>;
    onWordExportProgress: (callback: (event: WordExportProgressEvent) => void) => () => void;
  };
  systemFonts: {
    list: () => Promise<string[]>;
  };
}
