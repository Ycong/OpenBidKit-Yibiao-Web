// 暗标合规检查命名空间路由（受保护，按项目隔离，叠加 bid-check 模块门禁）。
// 程序检查与程序修复走 OpenXmlHelper 的 blind-check-inspect / blind-check-fix；
// AI 复核与 AI 修复走 Agent（blind-check-dump 导出正文），AI 预设提取走项目 AI JSON 请求。
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { AgentService } from '../agent/types';
import { getProjectId } from '../auth/middleware';
import { collectParsedImports, collectRawUploads } from '../document/multipart';
import { buildMerged } from '../config/store';
import { getAiService } from '../ai/service';
import {
  clearBlindCheck,
  createPreset,
  deletePreset,
  importFile,
  listCredentialWords,
  listPresets,
  loadState,
  readTechnicalPlanTender,
  removeFile,
  saveUiState,
  selectPreset,
  setCredentialWordsResolver,
  updatePreset,
} from '../blind-check/store';
import { readFixedDocument, runBlindCheckAiReview, runBlindCheckFix, runBlindCheckInspection } from '../blind-check/service';
import { runBlindCheckPresetExtraction } from '../blind-check/presetExtractionService';
import { cancelBlindCheckTask } from '../blind-check/taskProgress';
import type { BlindCheckTaskField } from '../blind-check/taskRegistry';
import type { BlindCheckTaskState } from '../blind-check/types';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function bad(reply: FastifyReply, error: unknown, fallback: string, code = 400): FastifyReply {
  return reply.code(code).send({ error: errorMessage(error, fallback) });
}

const BLIND_CHECK_TASK_FIELDS: BlindCheckTaskField[] = ['checkTask', 'reviewTask', 'fixTask', 'extractionTask'];

function parseTaskField(value: unknown): BlindCheckTaskField | undefined | null {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = String(value).trim();
  const normalized = (BLIND_CHECK_TASK_FIELDS as string[]).includes(raw) ? raw : `${raw}Task`;
  return (BLIND_CHECK_TASK_FIELDS as string[]).includes(normalized) ? normalized as BlindCheckTaskField : null;
}

/**
 * 启动后台任务并立即拿到初始任务态（onStart 同步回调）。
 * 任务在后台继续执行，异常已由 service 写入任务态并广播 SSE；这里吞掉 rejection 防止未处理拒绝。
 */
function launchBlindCheckTask<T>(
  start: (onStart: (task: BlindCheckTaskState) => void) => Promise<T>,
  onBackgroundError?: (error: unknown) => void,
): Promise<BlindCheckTaskState> {
  return new Promise((resolve, reject) => {
    let delivered = false;
    try {
      const running = start((task) => {
        if (delivered) return;
        delivered = true;
        resolve(task);
      });
      running.catch((error) => {
        onBackgroundError?.(error);
        if (!delivered) {
          delivered = true;
          reject(error);
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

function taskErrorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code || '');
}

const COMPANY_SUFFIXES = ['股份有限公司', '有限责任公司', '集团有限公司', '集团股份有限公司', '有限公司'];

function companyShortName(name: string): string {
  const suffix = COMPANY_SUFFIXES.find((item) => name.endsWith(item));
  if (!suffix) return '';
  const shortName = name.slice(0, -suffix.length).trim();
  return shortName.length >= 4 ? shortName : '';
}

export async function blindCheckRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma?: PrismaClient }).prisma;
  const agentService = (app as unknown as { agentService?: AgentService }).agentService;
  setCredentialWordsResolver(async (projectId) => {
    if (!prisma) return [];
    const [project, personnel, credentialProfile] = await Promise.all([
      prisma.project.findUnique({ where: { id: projectId }, select: { bidderName: true } }),
      prisma.personnelProfile.findMany({ select: { name: true, phone: true } }),
      prisma.credentialProfile.findUnique({ where: { id: 1 } }),
    ]);
    const words: Array<{ label: string; value: string }> = [];
    const seen = new Set<string>();
    const push = (label: string, raw: unknown) => {
      const value = String(raw || '').trim();
      if (value.length < 2 || seen.has(value)) return;
      seen.add(value);
      words.push({ label, value });
    };
    // 与桌面 blindCheckStore 一致：优先使用资信库企业档案字段；旧数据回退到项目投标方名称。
    const company = String(credentialProfile?.companyName || project?.bidderName || '').trim();
    if (company.length >= 2) {
      push('企业名称', company);
      const shortName = companyShortName(company);
      if (shortName) push('企业简称', shortName);
    }
    if (credentialProfile) {
      const profileFields: Array<[keyof typeof credentialProfile, string]> = [
        ['unifiedSocialCreditCode', '统一社会信用代码'],
        ['legalRepresentative', '法定代表人'],
        ['phone', '联系电话'],
        ['email', '电子邮箱'],
        ['address', '注册地址'],
        ['bankAccountName', '开户名称'],
        ['bankAccountNumber', '银行账号'],
      ];
      for (const [field, label] of profileFields) push(label, credentialProfile[field]);
    }
    for (const person of personnel) {
      push('人员姓名', person.name);
      const phone = String(person.phone || '').trim();
      if (phone.length >= 5) push('联系电话', phone);
    }
    return words;
  });
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => {
    const body = (req as FastifyRequest & { body: unknown }).body;
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  };
  const projectAi = async (projectId: number) => {
    if (!prisma) throw new Error('AI 配置不可用');
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
    if (!project) throw new Error('项目不存在');
    const config = await buildMerged(prisma, project.ownerId);
    return { ai: getAiService(), config: { ...config, __sseProjectId: projectId } };
  };
  const projectAiRequestJson = async (projectId: number): Promise<(request: Record<string, unknown>) => Promise<unknown>> => {
    const { ai, config } = await projectAi(projectId);
    return (request) => ai.requestJson(config, request);
  };
  const projectAiChat = async (projectId: number): Promise<(request: any) => Promise<string>> => {
    const { ai, config } = await projectAi(projectId);
    return (request) => ai.chat(config, request);
  };

  app.get('/blind-check/state', async (req) => loadState(getProjectId(req)));

  app.get('/blind-check/presets', async (req) => listPresets(getProjectId(req)));

  app.get('/blind-check/credential-words', async (req) => listCredentialWords(getProjectId(req)));

  app.post('/blind-check/import-file', async (req, reply) => {
    const { files, errors } = await collectRawUploads(req);
    const file = files[0];
    if (!file) return bad(reply, errors[0] || '未选择文件', '未选择文件', 422);
    try {
      return await importFile(getProjectId(req), file.fileName, file.buffer);
    } catch (error) {
      return bad(reply, error, '上传待检文档失败', 422);
    }
  });

  app.post('/blind-check/remove-file', async (req) => removeFile(getProjectId(req)));

  app.post('/blind-check/clear', async (req) => clearBlindCheck(getProjectId(req)));

  app.post('/blind-check/ui-state', async (req) => saveUiState(getProjectId(req), bodyOf(req)));

  app.post('/blind-check/select-preset', async (req, reply) => {
    const body = bodyOf(req);
    try {
      return await selectPreset(getProjectId(req), String(body.presetId || ''));
    } catch (error) {
      return bad(reply, error, '选择预设失败');
    }
  });

  app.post('/blind-check/presets', async (req, reply) => {
    const body = bodyOf(req);
    try {
      const { preset, state } = await createPreset(getProjectId(req), {
        name: body.name !== undefined ? String(body.name) : undefined,
        basePresetId: body.basePresetId !== undefined ? String(body.basePresetId) : undefined,
      });
      return { preset, state };
    } catch (error) {
      return bad(reply, error, '创建预设失败');
    }
  });

  app.post('/blind-check/presets/:id', async (req, reply) => {
    const params = req.params as { id?: string };
    const body = bodyOf(req);
    try {
      const state = await updatePreset(getProjectId(req), String(params.id || ''), {
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
        ...(body.profile !== undefined ? { profile: body.profile } : {}),
      });
      return state;
    } catch (error) {
      return bad(reply, error, '保存预设失败');
    }
  });

  app.delete('/blind-check/presets/:id', async (req, reply) => {
    const params = req.params as { id?: string };
    try {
      return await deletePreset(getProjectId(req), String(params.id || ''));
    } catch (error) {
      return bad(reply, error, '删除预设失败');
    }
  });

  app.post('/blind-check/run-check', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const task = await launchBlindCheckTask(
        (onStart) => runBlindCheckInspection(projectId, {}, { onStart }),
        (error) => req.log.warn({ err: error, projectId }, 'blind-check run-check background failed'),
      );
      return reply.code(202).send({ ok: true, task });
    } catch (error) {
      return bad(reply, error, '暗标合规检查失败', taskErrorCode(error) === 'TASK_ACTIVE' ? 409 : 400);
    }
  });

  app.post('/blind-check/cancel', async (req, reply) => {
    const body = bodyOf(req);
    const field = parseTaskField(body.field !== undefined ? body.field : body.type);
    if (field === null) {
      return reply.code(400).send({
        error: `无效的任务类型，可选：${BLIND_CHECK_TASK_FIELDS.join('、')}`,
      });
    }
    const cancelled = cancelBlindCheckTask(getProjectId(req), field);
    return {
      ok: true,
      cancelled,
      message: cancelled.length ? '已请求取消任务' : '没有正在运行的任务',
    };
  });

  app.get('/blind-check/tender-sources', async (req) => {
    const tender = await readTechnicalPlanTender(getProjectId(req));
    return { technicalPlan: { available: tender.available, fileName: tender.fileName } };
  });

  app.post('/blind-check/extract-preset', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const requestJson = await projectAiRequestJson(projectId);
      const task = await launchBlindCheckTask(
        (onStart) => runBlindCheckPresetExtraction(projectId, { source: 'technical-plan', requestJson, onTaskStart: onStart }),
        (error) => req.log.warn({ err: error, projectId }, 'blind-check extract-preset background failed'),
      );
      return reply.code(202).send({ ok: true, task });
    } catch (error) {
      return bad(reply, error, '从招标文件提取格式要求失败', taskErrorCode(error) === 'TASK_ACTIVE' ? 409 : 400);
    }
  });

  app.post('/blind-check/extract-preset-file', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const { docs, errors, officeMissing } = await collectParsedImports(req);
      const doc = docs[0];
      if (!doc) {
        return bad(reply, errors[0] || '未上传招标文件', '未上传招标文件', officeMissing ? 415 : 422);
      }
      const requestJson = await projectAiRequestJson(projectId);
      const task = await launchBlindCheckTask(
        (onStart) => runBlindCheckPresetExtraction(projectId, {
          source: 'file',
          fileName: doc.fileName,
          content: doc.markdown,
          requestJson,
          onTaskStart: onStart,
        }),
        (error) => req.log.warn({ err: error, projectId }, 'blind-check extract-preset-file background failed'),
      );
      return reply.code(202).send({ ok: true, task });
    } catch (error) {
      return bad(reply, error, '从招标文件提取格式要求失败', taskErrorCode(error) === 'TASK_ACTIVE' ? 409 : 400);
    }
  });

  app.post('/blind-check/run-review', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const project = prisma ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      let aiChat: ((request: any) => Promise<string>) | undefined;
      try {
        aiChat = await projectAiChat(projectId);
      } catch (error) {
        req.log.warn({ err: error, projectId }, 'blind-check image inspection chat unavailable');
      }
      const task = await launchBlindCheckTask(
        (onStart) => runBlindCheckAiReview(projectId, {
          projectName: project?.name,
          deps: { agentService, aiChat },
          onTaskStart: onStart,
        }),
        (error) => req.log.warn({ err: error, projectId }, 'blind-check run-review background failed'),
      );
      return reply.code(202).send({ ok: true, task });
    } catch (error) {
      return bad(reply, error, '暗标 AI 复核失败', taskErrorCode(error) === 'TASK_ACTIVE' ? 409 : 400);
    }
  });

  app.post('/blind-check/run-fix', async (req, reply) => {
    const body = bodyOf(req);
    try {
      const projectId = getProjectId(req);
      let aiChat: ((request: any) => Promise<string>) | undefined;
      try {
        aiChat = await projectAiChat(projectId);
      } catch (error) {
        req.log.warn({ err: error, projectId }, 'blind-check image inspection chat unavailable');
      }
      const task = await launchBlindCheckTask(
        (onStart) => runBlindCheckFix(projectId, {
          fixRules: body.fixRules,
          ai: typeof body.ai === 'boolean' ? body.ai : undefined,
          deps: { agentService, aiChat },
          onTaskStart: onStart,
        }),
        (error) => req.log.warn({ err: error, projectId }, 'blind-check run-fix background failed'),
      );
      return reply.code(202).send({ ok: true, task });
    } catch (error) {
      return bad(reply, error, '暗标自动修复失败', taskErrorCode(error) === 'TASK_ACTIVE' ? 409 : 400);
    }
  });

  app.get('/blind-check/fixed-document', async (req, reply) => {
    try {
      const { buffer, fileName } = await readFixedDocument(getProjectId(req));
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header('Content-Length', String(buffer.length))
        .header('Cache-Control', 'no-store')
        .send(buffer);
    } catch (error) {
      return bad(reply, error, '下载修复副本失败', 404);
    }
  });
}
