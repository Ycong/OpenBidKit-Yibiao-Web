// 容器系统字体枚举（fc-list）：供模板设置页字体下拉展示容器真实可用中文字体。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface SystemFontEntry {
  family: string;
  style?: string;
  file?: string;
}

export interface SystemFontsResult {
  families: string[];
  fonts: SystemFontEntry[];
}

type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile) as unknown as ExecFileFn;

/** 解析 `fc-list --format '%{family}\t%{style}\t%{file}\n'` 输出。 */
export function parseFcListOutput(stdout: string): SystemFontsResult {
  const families = new Set<string>();
  const fonts: SystemFontEntry[] = [];
  const seen = new Set<string>();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [familyField = '', styleField = '', fileField = ''] = line.split('\t');
    const names = familyField.split(',').map((name) => name.trim()).filter(Boolean);
    if (!names.length) continue;
    for (const name of names) families.add(name);
    const family = names[0];
    const style = styleField.trim();
    const file = fileField.trim();
    const key = `${family}|${style}|${file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fonts.push({ family, ...(style ? { style } : {}), ...(file ? { file } : {}) });
  }
  return {
    families: [...families].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    fonts: fonts.sort((a, b) => (a.family < b.family ? -1 : a.family > b.family ? 1 : 0)
      || (String(a.style || '') < String(b.style || '') ? -1 : String(a.style || '') > String(b.style || '') ? 1 : 0)),
  };
}

export async function listSystemFonts(exec: ExecFileFn = execFileAsync): Promise<SystemFontsResult> {
  let stdout = '';
  try {
    const result = await exec(
      'fc-list',
      ['--format', '%{family}\t%{style}\t%{file}\n'],
      { timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
    );
    stdout = String(result.stdout || '');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`无法枚举系统字体（fc-list 不可用或执行失败）：${message}`);
  }
  return parseFcListOutput(stdout);
}
