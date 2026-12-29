// 导出失败现场（移植自桌面 client/electron/services/bidDocumentExportFailure.cjs）。
//
// Web 没有 Electron app 路径：失败现场落在项目工作区 technical-plan/export-failures/<id>/failure.json，
// 正文和导出配置仍以 PG/工作区为准，不复制正文。整本 HTML/临时资产由导出链路在内存中生成，
// 此处只保存错误链、导出配置快照与阶段；失败现场目录供 AI 调整（origin=export）只读查阅。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWorkspacePaths } from '../document/paths';

export const EXPORT_FAILURE_DIR = 'technical-plan/export-failures';

const PHASE_LABELS: Record<string, string> = {
  inspect: '导出前检查',
  assemble: '读取正文',
  business: '生成商务模版',
  convert: '转换整本 Word',
  'page-numbers': '回填目录页码',
  refresh: '刷新调整结果',
};

export interface ExportFailureErrorLink {
  message: string;
  code?: string;
  stack?: string;
}

export interface ExportFailureSnapshot {
  project_name?: string;
  export_format?: unknown;
  export_template_scope?: string;
  unify_heading_numbering?: boolean;
  workspaceDir?: string;
}

export interface ExportFailureRecord {
  id: string;
  at: string;
  errors: ExportFailureErrorLink[];
  snapshot: ExportFailureSnapshot;
  details: {
    phase?: string;
    issues?: Array<{ section?: string; file?: string; problems?: string[] }>;
    [key: string]: unknown;
  };
  artifacts: Record<string, string>;
  dir?: string;
}

function failureRoot(projectId: number): string {
  return createWorkspacePaths(projectId).resolve(EXPORT_FAILURE_DIR);
}

export function isValidExportFailureId(id: unknown): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(id);
}

/**
 * 仅在失败后固化失败现场；保存失败不覆盖原错误（best-effort）。
 * 返回 failure id；调用方把它放进错误响应与任务统计，供「AI 修复导出失败」入口使用。
 */
export function captureExportFailure(
  projectId: number,
  snapshot: ExportFailureSnapshot,
  error: unknown,
  details: { phase?: string; issues?: Array<{ section?: string; file?: string; problems?: string[] }>; [key: string]: unknown } = {},
): string | null {
  const err = error as { export_failure_id?: string; message?: string } | undefined;
  if (err?.export_failure_id && isValidExportFailureId(err.export_failure_id)) return err.export_failure_id;
  try {
    const id = crypto.randomUUID();
    const dir = path.join(failureRoot(projectId), id);
    fs.mkdirSync(dir, { recursive: true });
    const errors: ExportFailureErrorLink[] = [];
    let current: any = error;
    for (let index = 0; current && errors.length < 8; index += 1) {
      errors.push({
        message: current.message ? String(current.message) : String(current),
        ...(current.code ? { code: String(current.code) } : {}),
        ...(current.stack ? { stack: String(current.stack) } : {}),
      });
      current = current.cause;
    }
    const { phase, issues, ...rest } = details || {};
    const record: ExportFailureRecord = {
      id,
      at: new Date().toISOString(),
      errors,
      snapshot: {
        project_name: snapshot?.project_name,
        export_format: snapshot?.export_format,
        export_template_scope: snapshot?.export_template_scope,
        unify_heading_numbering: snapshot?.unify_heading_numbering,
        workspaceDir: snapshot?.workspaceDir,
      },
      details: { ...(phase ? { phase } : {}), ...(issues ? { issues } : {}), ...rest },
      artifacts: {},
    };
    fs.writeFileSync(path.join(dir, 'failure.json'), JSON.stringify(record, null, 2), 'utf8');
    if (err && typeof err === 'object') err.export_failure_id = id;
    return id;
  } catch {
    return null;
  }
}

export function readExportFailure(projectId: number, id: string | undefined): ExportFailureRecord | null {
  if (!isValidExportFailureId(id)) return null;
  const dir = path.join(failureRoot(projectId), String(id));
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'failure.json'), 'utf8')) as ExportFailureRecord;
    return { ...record, dir };
  } catch {
    return null;
  }
}

/** 读取最近一次保存的失败现场（目录不存在时返回 null）。 */
export function readLatestExportFailure(projectId: number): ExportFailureRecord | null {
  try {
    const root = failureRoot(projectId);
    const entries = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isValidExportFailureId(entry.name))
      .map((entry) => {
        try {
          return { id: entry.name, at: fs.statSync(path.join(root, entry.name, 'failure.json')).mtime.toISOString() };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as Array<{ id: string; at: string }>;
    entries.sort((a, b) => b.at.localeCompare(a.at));
    return entries.length ? readExportFailure(projectId, entries[0].id) : null;
  } catch {
    return null;
  }
}

/**
 * 修复要求由程序按失败现场拼出：预检问题逐节列出，其他阶段给出错误链和现场文件用途。
 * 只写失败信息和导出特有的处理要点；完成方式由调整提示按任务类型统一给出。
 */
export function buildExportRepairRequirement(failure: ExportFailureRecord): string {
  const phase = failure.details?.phase;
  const issues = failure.details?.issues || [];
  const problem = phase === 'inspect' && issues.length
    ? `导出前检查发现以下小节的正文结构问题：\n${issues.map((issue) => `- ${issue.section || ''}（${issue.file || ''}）：${(issue.problems || []).join('；')}`).join('\n')}`
    : `导出在“${PHASE_LABELS[String(phase)] || phase || '未知'}”阶段失败，报错：\n${failure.errors.map((error) => error.message).join('\n')}`;
  const files = [
    'failure.json：错误链（含堆栈）、失败阶段与导出配置快照',
    failure.artifacts?.html && 'assembled.html：本次交给转换器的整本 HTML',
    failure.artifacts?.helper && 'helper/：转换器的请求和结果',
    failure.artifacts?.assets && 'assets/：本次转换使用的图片副本',
    failure.artifacts?.business && 'business.docx：本次生成的商务模版',
  ].filter(Boolean);
  return `${problem}

失败现场（只读）：${failure.dir}
${files.map((item) => `- ${item}`).join('\n')}

处理要点：
1. 按报错定位到具体小节或文件；需要时查阅源码中抛出该错误的位置，弄清它要求的结构。
2. 不靠删除正文段落、图片或小节来规避报错。`;
}
