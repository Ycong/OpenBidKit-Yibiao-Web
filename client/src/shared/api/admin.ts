import { http } from './http';

export type StorageCategoryKey = 'users' | 'shared' | 'agent-runtime' | 'agent-cache' | 'ai-diagnostics' | 'other';

export interface StorageCategoryUsage {
  key: StorageCategoryKey;
  label: string;
  bytes: number;
  files: number;
  directories: number;
  cleanable: boolean;
}

export interface StorageUsage {
  dataDir: string;
  exists: boolean;
  totalBytes: number;
  totalFiles: number;
  categories: StorageCategoryUsage[];
  cleanableBytes: number;
  generatedAt: string;
}

export interface StorageCleanResult {
  cleaned: string[];
  skipped: string[];
  freedBytes: number;
  freedFiles: number;
  usage: StorageUsage;
  success?: boolean;
  message?: string;
}

export async function getStorageUsage(): Promise<StorageUsage> {
  const { data } = await http.get<StorageUsage>('/admin/storage/usage', { timeout: 60000 });
  return data;
}

/** 清理可再生的 Agent 缓存与 AI 诊断日志；不传 categories 时服务端清理全部允许项。 */
export async function cleanStorage(categories?: string[]): Promise<StorageCleanResult> {
  const { data } = await http.post<StorageCleanResult>('/admin/storage/clean', categories?.length ? { categories } : {}, { timeout: 120000 });
  return data;
}
