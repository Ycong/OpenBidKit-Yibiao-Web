// 存储用量统计与安全清理（管理员设置页运维）。
// 只清理明确可再生的缓存/日志目录（agent-cache、ai-diagnostics），绝不动用户工作区与共享资料库。
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataDir } from '../document/paths';

export type StorageCategoryKey = 'users' | 'shared' | 'agent-runtime' | 'agent-cache' | 'ai-diagnostics' | 'other';

export const STORAGE_CATEGORY_LABELS: Record<StorageCategoryKey, string> = {
  users: '用户工作区',
  shared: '共享资料库',
  'agent-runtime': 'Agent 运行时',
  'agent-cache': 'Agent 缓存',
  'ai-diagnostics': 'AI 诊断日志',
  other: '其他',
};

export const STORAGE_CLEANABLE_CATEGORIES = ['agent-cache', 'ai-diagnostics'] as const;
export type StorageCleanableCategory = (typeof STORAGE_CLEANABLE_CATEGORIES)[number];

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
}

interface PathMeasure {
  bytes: number;
  files: number;
  directories: number;
}

async function measurePath(target: string): Promise<PathMeasure> {
  const result: PathMeasure = { bytes: 0, files: 0, directories: 0 };
  const visit = async (current: string): Promise<void> => {
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch {
      return;
    }
    if (stats.isSymbolicLink()) return;
    if (stats.isDirectory()) {
      result.directories += 1;
      let entries: string[];
      try {
        entries = await fs.readdir(current);
      } catch {
        return;
      }
      for (const entry of entries) await visit(path.join(current, entry));
    } else if (stats.isFile()) {
      result.files += 1;
      result.bytes += stats.size;
    }
  };
  await visit(target);
  return result;
}

function categoryOfTopLevel(name: string): StorageCategoryKey {
  if (/^\d+$/.test(name)) return 'users';
  if (name === 'shared') return 'shared';
  if (name === 'agent-runtime') return 'agent-runtime';
  if (name === 'agent-cache') return 'agent-cache';
  if (name === 'ai-diagnostics') return 'ai-diagnostics';
  return 'other';
}

export async function getStorageUsage(dataDir: string = getDataDir()): Promise<StorageUsage> {
  const categories = new Map<StorageCategoryKey, StorageCategoryUsage>();
  for (const key of Object.keys(STORAGE_CATEGORY_LABELS) as StorageCategoryKey[]) {
    categories.set(key, {
      key,
      label: STORAGE_CATEGORY_LABELS[key],
      bytes: 0,
      files: 0,
      directories: 0,
      cleanable: (STORAGE_CLEANABLE_CATEGORIES as readonly string[]).includes(key),
    });
  }
  let exists = false;
  try {
    const stats = await fs.stat(dataDir);
    exists = stats.isDirectory();
  } catch {
    exists = false;
  }
  if (exists) {
    let entries: string[] = [];
    try {
      entries = await fs.readdir(dataDir);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      const measure = await measurePath(path.join(dataDir, entry));
      const bucket = categories.get(categoryOfTopLevel(entry))!;
      bucket.bytes += measure.bytes;
      bucket.files += measure.files;
      bucket.directories += measure.directories;
    }
  }
  const list = [...categories.values()];
  return {
    dataDir,
    exists,
    totalBytes: list.reduce((sum, item) => sum + item.bytes, 0),
    totalFiles: list.reduce((sum, item) => sum + item.files, 0),
    categories: list,
    cleanableBytes: list.filter((item) => item.cleanable).reduce((sum, item) => sum + item.bytes, 0),
    generatedAt: new Date().toISOString(),
  };
}

/** 清理可再生的缓存/日志目录；不可清理项写入 skipped，不删除。 */
export async function cleanStorage(
  dataDir: string = getDataDir(),
  categories?: string[],
): Promise<StorageCleanResult> {
  const requested = Array.isArray(categories) && categories.length
    ? categories
    : [...STORAGE_CLEANABLE_CATEGORIES];
  const allowed = new Set<string>(STORAGE_CLEANABLE_CATEGORIES);
  const cleaned: string[] = [];
  const skipped: string[] = [];
  let freedBytes = 0;
  let freedFiles = 0;
  for (const key of requested) {
    if (!allowed.has(key)) {
      skipped.push(key);
      continue;
    }
    const target = path.join(dataDir, key);
    const before = await measurePath(target);
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(target, { recursive: true }).catch(() => undefined);
    freedBytes += before.bytes;
    freedFiles += before.files;
    cleaned.push(key);
  }
  return {
    cleaned,
    skipped,
    freedBytes,
    freedFiles,
    usage: await getStorageUsage(dataDir),
  };
}
