// 可行性研究报告 Web API（/api/feasibility-report/*），按当前项目（X-Project-Id）隔离。
// 后台任务启动接口立即返回最新状态，任务进度经 SSE 'feasibility-report' 通道推送。
import { http } from './http';
import type {
  FeasibilityOutlineTemplate,
  FeasibilityProjectInfo,
  FeasibilityReportState,
  FeasibilitySaveOutlineRequest,
} from '../../features/feasibility-report/types';

export interface FeasibilityImportResult {
  success: boolean;
  message: string;
  state?: FeasibilityReportState;
  errors?: string[];
  officeMissing?: boolean;
}

export interface FeasibilityMutationResult {
  success: boolean;
  message: string;
  state: FeasibilityReportState;
}

export const feasibilityReportApi = {
  loadState(): Promise<FeasibilityReportState> {
    return http.get<FeasibilityReportState>('/feasibility-report/state').then((res) => res.data);
  },
  updateStep(step: string): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/step', { step }).then((res) => res.data);
  },
  saveProjectInfo(projectInfo: FeasibilityProjectInfo): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/project-info', { projectInfo }).then((res) => res.data);
  },
  importSources(files: File[]): Promise<FeasibilityImportResult> {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    return http.post<FeasibilityImportResult>('/feasibility-report/import-sources', form, { timeout: 300000 }).then((res) => res.data);
  },
  removeSource(sourceId: string): Promise<FeasibilityImportResult> {
    return http.post<FeasibilityImportResult>('/feasibility-report/remove-source', { sourceId }).then((res) => res.data);
  },
  async readSourceMarkdown(sourceId: string): Promise<string> {
    const res = await http.get<{ markdown?: string }>(`/feasibility-report/sources/${encodeURIComponent(sourceId)}/markdown`);
    return String(res.data?.markdown || '');
  },
  saveAnalysis(markdown: string): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/analysis', { markdown }).then((res) => res.data);
  },
  saveOutlineConfig(payload: { outlineTemplate: FeasibilityOutlineTemplate; targetWords: number; referenceDocumentIds: string[] }): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/outline-config', payload).then((res) => res.data);
  },
  saveOutline(payload: FeasibilitySaveOutlineRequest): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/outline', payload).then((res) => res.data);
  },
  saveKeyParameters(markdown: string): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/key-parameters', { markdown }).then((res) => res.data);
  },
  saveChapterContent(payload: { nodeId: string; content: string }): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/chapter-content', payload).then((res) => res.data);
  },
  clear(): Promise<FeasibilityMutationResult> {
    return http.post<FeasibilityMutationResult>('/feasibility-report/clear', {}).then((res) => res.data);
  },
  startAnalysis(): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-analysis', {}).then((res) => res.data);
  },
  startOutline(config: { outlineTemplate: FeasibilityOutlineTemplate; targetWords: number; referenceDocumentIds: string[] }): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-outline', config).then((res) => res.data);
  },
  startOutlineAdjustment(requirement: string): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-outline-adjustment', { requirement }).then((res) => res.data);
  },
  startParameters(): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-parameters', {}).then((res) => res.data);
  },
  startContent(payload: { onlyMissing?: boolean; resume?: boolean } = {}): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-content', payload).then((res) => res.data);
  },
  pauseContent(): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/pause-content', {}).then((res) => res.data);
  },
  startHumanWriting(): Promise<FeasibilityReportState> {
    return http.post<FeasibilityReportState>('/feasibility-report/start-human-writing', {}).then((res) => res.data);
  },
};

export function feasibilityErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return String(data?.error || (error instanceof Error ? error.message : '')) || fallback;
}
