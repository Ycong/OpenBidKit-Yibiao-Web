// 暗标合规检查 Web API（/api/blind-check/*），按当前项目（X-Project-Id）隔离。
import { http } from './http';
import type {
  BlindCheckCredentialWord,
  BlindCheckPreset,
  BlindCheckProfile,
  BlindCheckTaskState,
  BlindCheckTenderSources,
  BlindCheckWorkspaceState,
} from '../../features/blind-check/types';

export interface BlindCheckWebState extends BlindCheckWorkspaceState {
  currentSignature: string | null;
  resultStale: boolean;
  fixStale: boolean;
  fixedDocumentAvailable: boolean;
}

export interface BlindCheckCreatePresetResult {
  preset: BlindCheckPreset;
  state: BlindCheckWebState;
}

export interface BlindCheckPresetExtractionResult {
  preset: BlindCheckPreset;
  state: BlindCheckWebState;
  fieldCount: number;
  unverified: number;
  omissions: number;
  fewFields: boolean;
}

export interface BlindCheckTaskStartResult {
  ok: boolean;
  task: BlindCheckTaskState;
}

export interface BlindCheckCancelResult {
  ok: boolean;
  cancelled: string[];
  message: string;
}

export type BlindCheckTaskField = 'checkTask' | 'reviewTask' | 'fixTask' | 'extractionTask';

export const blindCheckApi = {
  loadState(): Promise<BlindCheckWebState> {
    return http.get<BlindCheckWebState>('/blind-check/state').then((res) => res.data);
  },
  listPresets(): Promise<BlindCheckPreset[]> {
    return http.get<BlindCheckPreset[]>('/blind-check/presets').then((res) => res.data);
  },
  credentialWords(): Promise<BlindCheckCredentialWord[]> {
    return http.get<BlindCheckCredentialWord[]>('/blind-check/credential-words').then((res) => res.data);
  },
  importFile(file: File): Promise<BlindCheckWebState> {
    const form = new FormData();
    form.append('file', file, file.name);
    return http.post<BlindCheckWebState>('/blind-check/import-file', form, { timeout: 120000 }).then((res) => res.data);
  },
  removeFile(): Promise<BlindCheckWebState> {
    return http.post<BlindCheckWebState>('/blind-check/remove-file').then((res) => res.data);
  },
  clear(): Promise<BlindCheckWebState> {
    return http.post<BlindCheckWebState>('/blind-check/clear').then((res) => res.data);
  },
  saveUiState(patch: { step?: string; presetTab?: string; resultTab?: string; fixRules?: string[]; fixAiEnabled?: boolean; useCredentialWords?: boolean }): Promise<BlindCheckWebState> {
    return http.post<BlindCheckWebState>('/blind-check/ui-state', patch).then((res) => res.data);
  },
  selectPreset(presetId: string): Promise<BlindCheckWebState> {
    return http.post<BlindCheckWebState>('/blind-check/select-preset', { presetId }).then((res) => res.data);
  },
  createPreset(payload: { name?: string; basePresetId?: string }): Promise<BlindCheckCreatePresetResult> {
    return http.post<BlindCheckCreatePresetResult>('/blind-check/presets', payload).then((res) => res.data);
  },
  tenderSources(): Promise<BlindCheckTenderSources> {
    return http.get<BlindCheckTenderSources>('/blind-check/tender-sources').then((res) => res.data);
  },
  extractPreset(): Promise<BlindCheckTaskStartResult> {
    return http.post<BlindCheckTaskStartResult>('/blind-check/extract-preset', {}).then((res) => res.data);
  },
  extractPresetFile(file: File): Promise<BlindCheckTaskStartResult> {
    const form = new FormData();
    form.append('file', file, file.name);
    return http.post<BlindCheckTaskStartResult>('/blind-check/extract-preset-file', form, { timeout: 120000 }).then((res) => res.data);
  },
  updatePreset(presetId: string, patch: { name?: string; description?: string; profile?: BlindCheckProfile }): Promise<BlindCheckWebState> {
    return http.post<BlindCheckWebState>(`/blind-check/presets/${encodeURIComponent(presetId)}`, patch).then((res) => res.data);
  },
  deletePreset(presetId: string): Promise<BlindCheckWebState> {
    return http.delete<BlindCheckWebState>(`/blind-check/presets/${encodeURIComponent(presetId)}`).then((res) => res.data);
  },
  runCheck(): Promise<BlindCheckTaskStartResult> {
    return http.post<BlindCheckTaskStartResult>('/blind-check/run-check', {}).then((res) => res.data);
  },
  runReview(): Promise<BlindCheckTaskStartResult> {
    return http.post<BlindCheckTaskStartResult>('/blind-check/run-review', {}).then((res) => res.data);
  },
  runFix(payload: { fixRules?: string[]; ai?: boolean } = {}): Promise<BlindCheckTaskStartResult> {
    return http.post<BlindCheckTaskStartResult>('/blind-check/run-fix', payload).then((res) => res.data);
  },
  cancelTask(field: BlindCheckTaskField): Promise<BlindCheckCancelResult> {
    return http.post<BlindCheckCancelResult>('/blind-check/cancel', { field }).then((res) => res.data);
  },
  async downloadFixedDocument(): Promise<{ blob: Blob; fileName: string }> {
    const response = await http.get<Blob>('/blind-check/fixed-document', { responseType: 'blob', timeout: 120000 });
    const disposition = String(response.headers['content-disposition'] || '');
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    let fileName = '标书_已修复.docx';
    if (match) {
      try {
        fileName = decodeURIComponent(match[1]);
      } catch {
        /* 使用默认文件名 */
      }
    }
    return { blob: response.data, fileName };
  },
};
