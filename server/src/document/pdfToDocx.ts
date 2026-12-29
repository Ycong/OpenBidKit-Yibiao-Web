// 招标 PDF → Word 原件（移植自桌面 fileService.cjs convertTenderPdf / paths.cjs getBundledMutoolPath）。
// 用 MuPDF 的 `mutool convert -F docx` 生成整份 Word，作为商务模板提取与抽章的 source_docx。
// 二进制路径由 env YIBIAO_MUTOOL_PATH 指定，未配置时按容器/仓库/测试机常见位置查找。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONVERT_TIMEOUT_MS = 180000;

/** 解析 mutool 可执行文件路径。 */
export function resolveMutoolPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.YIBIAO_MUTOOL_PATH || '').trim();
  if (configured) return configured;
  const candidates = [
    '/app/vendor/mutool/mutool',
    path.resolve(process.cwd(), 'vendor/mutool/linux-x64/mutool'),
    path.resolve(process.cwd(), 'server/vendor/mutool/linux-x64/mutool'),
    path.resolve(process.cwd(), '../server/vendor/mutool/linux-x64/mutool'),
    '/opt/yibiao-headless/mutool/linux-x64/mutool',
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

export function isMutoolAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return fs.existsSync(resolveMutoolPath(env));
  } catch {
    return false;
  }
}

function isZipHeader(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(4);
      fs.readSync(fd, header, 0, 4, 0);
      return header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function runProcess(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`命令执行超时: ${command}`));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += String(chunk || ''); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk || ''); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`命令执行失败(${code}): ${command}\n${(stderr || stdout).trim()}`));
    });
  });
}

/**
 * 把招标 PDF 转成 docx 原件。失败抛错，由调用方决定是否阻断导入。
 */
export async function convertPdfToDocx(
  inputPath: string,
  outputPath: string,
  options: { command?: string; timeoutMs?: number } = {},
): Promise<void> {
  const command = options.command || resolveMutoolPath();
  if (!fs.existsSync(command)) {
    const error = new Error(`PDF 转 Word 工具尚未安装：${command}`) as Error & { code?: string };
    error.code = 'MUTOOL_MISSING';
    throw error;
  }
  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.promises.rm(outputPath, { force: true }).catch(() => undefined);
  try {
    await runProcess(command, ['convert', '-F', 'docx', '-o', outputPath, inputPath], options.timeoutMs ?? CONVERT_TIMEOUT_MS);
  } catch (error) {
    throw new Error(`${path.basename(inputPath)}：PDF 转 Word 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!fs.existsSync(outputPath) || !isZipHeader(outputPath)) {
    throw new Error(`${path.basename(inputPath)}：PDF 转 Word 未生成有效 DOCX`);
  }
}
