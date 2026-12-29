// Mermaid 图本地缓存（移植自 utils/mermaidCache.cjs）。
// 桌面旧版用 mermaid.ink 远程转图；Web 改为本地无头 Chromium 渲染（见 illustration/render.ts renderMermaidToPng），
// 渲染结果仍按源码哈希缓存到 <dataDir>/shared/mermaid-cache/，避免重复渲染。
// 本地渲染与 mermaid.ink 输出不同，缓存版本号 +1 使旧缓存自然失效。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../document/paths';

const MERMAID_CACHE_DIR_NAME = 'mermaid-cache';
const MERMAID_CACHE_VERSION = 2;
const MERMAID_CACHE_OUTPUT_TYPE = 'png';
const MERMAID_CACHE_THEME = 'default';
const MERMAID_CACHE_BG_COLOR = '!white';

export function normalizeMermaidCode(value: string): string {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function createMermaidCacheHash(code: string): string {
  const payload = {
    version: MERMAID_CACHE_VERSION,
    outputType: MERMAID_CACHE_OUTPUT_TYPE,
    theme: MERMAID_CACHE_THEME,
    bgColor: MERMAID_CACHE_BG_COLOR,
    code: normalizeMermaidCode(code),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

function getMermaidCacheDir(): string {
  return path.join(getDataDir(), 'shared', MERMAID_CACHE_DIR_NAME);
}

function getMermaidCacheFilePath(hash: string): string {
  return path.join(getMermaidCacheDir(), `${hash}.png`);
}

export interface MermaidCacheEntry {
  hash: string;
  code: string;
  filePath: string;
  exists: boolean;
}

export function getMermaidCacheEntry(code: string): MermaidCacheEntry {
  const normalizedCode = normalizeMermaidCode(code);
  const hash = createMermaidCacheHash(normalizedCode);
  const filePath = getMermaidCacheFilePath(hash);
  return { hash, code: normalizedCode, filePath, exists: fs.existsSync(filePath) };
}

export function saveMermaidCacheImage(hash: string, buffer: Buffer): void {
  if (!buffer?.length) return;
  const cacheDir = getMermaidCacheDir();
  fs.mkdirSync(cacheDir, { recursive: true });
  const filePath = getMermaidCacheFilePath(hash);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
  fs.renameSync(tempPath, filePath);
}
