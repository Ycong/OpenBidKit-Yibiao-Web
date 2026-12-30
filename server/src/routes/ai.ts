import type { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import type { JwtPayload } from '../auth/middleware';
import { getProjectIdHeader } from '../auth/middleware';
import type { PrismaClient } from '@prisma/client';
import { buildMerged } from '../config/store';
import { getAiService } from '../ai/service';
import {
  collectAiImageUploadParts,
  collectAttachmentPartIds,
  deleteAiImageAttachments,
  materializeAttachmentParts,
  saveAiImageAttachments,
  type AiImageAttachmentScope,
} from '../ai/imageAttachments';

// 受保护路由（需登录）：AI 代理。服务端持真实 key，浏览器永远拿不到明文 key。
// POST /api/ai/chat             → 文本对话（上游流式内部聚合，返回完整 content 字符串）
// POST /api/ai/request-json     → JSON 结构化请求（带重试 + 修复，返回解析后对象）
// POST /api/ai/list-models      → 拉取上游模型列表（body 为表单 config 覆盖，可选）
// POST /api/ai/test-image-model → 生图模型连通性测试（body 为表单 config，含真实 key）
export async function aiRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const ai = getAiService();

  // 提示词前缀缓存命中统计（进程级）：warmup 成功/失败、输入 token 与命中 token。
  // 供应商不返回 cached_tokens 时命中 token 为 0，仍可观察预热是否生效。
  app.get('/ai/prompt-cache/stats', async () => ai.getPromptPrefixCacheStats());

  // aiService 抛出的 Error 带 .status/.message + 可能的 aiHttpError（上游响应）。
  // 关键：绝不能把上游 401（API key 无效）透传成路由 401——客户端 http 拦截器会把 401
  // 当作"JWT 失效"自动登出。上游错误统一映射为 502（网关），本地配置/校验错误 400。
  function sendError(reply: any, error: any) {
    let code = 500;
    if (error?.aiHttpError || error?.ai_http_error) code = 502;
    // 仅透传本地校验/作用域错误；绝不透传 401，避免客户端误判 JWT 失效自动登出。
    else if ([400, 403, 404, 409].includes(error?.status)) code = error.status;
    else if ([400, 403, 404, 409].includes(error?.statusCode)) code = error.statusCode;
    reply.code(code);
    return { success: false, message: error?.message || 'AI 请求失败' };
  }

  // 在 config 上打戳当前项目 id（best-effort 读 X-Project-Id 头；/ai 非项目作用域，不强求），
  // 供 aiService 深栈里的 emitAiHttpError 据此向触发项目的 SSE 通道 fan-out AI 上游错误。
  function stampProjectId(config: any, req: FastifyRequest): any {
    const projectId = getProjectIdHeader(req);
    if (config && typeof config === 'object' && projectId) {
      config.__sseProjectId = projectId;
    }
    return config;
  }

  // 图片附件作用域：有项目头时按项目隔离并校验项目访问权；无项目头时按当前用户隔离。
  // 图片本体只落临时目录，不写项目状态；引用时在同一作用域解析，跨项目/跨用户不可用。
  async function resolveAttachmentScope(req: FastifyRequest): Promise<AiImageAttachmentScope> {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    const projectHeader = getProjectIdHeader(req);
    if (!projectHeader) return { kind: 'user', id: user.id };
    const projectId = Number(projectHeader);
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
    if (!project) {
      const error = new Error('项目不存在') as Error & { status: number };
      error.status = 404;
      throw error;
    }
    if (project.ownerId !== user.id && user.role !== 'admin') {
      const error = new Error('无权访问该项目') as Error & { status: number };
      error.status = 403;
      throw error;
    }
    return { kind: 'project', id: projectId };
  }

  async function cleanupAttachments(scope: AiImageAttachmentScope | null, ids: string[]): Promise<void> {
    if (!scope || !ids.length) return;
    await deleteAiImageAttachments(scope, ids).catch(() => undefined);
  }

  // POST /api/ai/attachments（multipart，单字段可多文件）→ 临时图片附件元数据。
  // 客户端只拿 id，不把 base64 写入项目状态；通用聊天/请求结束后自动清理。
  app.post('/ai/attachments', async (req, reply) => {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    try {
      const scope = await resolveAttachmentScope(req);
      const config = await buildMerged(prisma, user.id);
      if (!config?.multimodal_enabled) {
        reply.code(400);
        return { success: false, message: '当前文本模型未开启多模态支持，请在设置中开启后重试' };
      }
      const uploads = await collectAiImageUploadParts(req);
      const attachments = await saveAiImageAttachments(scope, uploads);
      return { success: true, attachments };
    } catch (error: any) {
      return sendError(reply, error);
    }
  });

  app.delete('/ai/attachments/:id', async (req, reply) => {
    try {
      const scope = await resolveAttachmentScope(req);
      const id = String((req.params as { id?: string })?.id || '');
      await deleteAiImageAttachments(scope, [id]);
      return { success: true };
    } catch (error: any) {
      return sendError(reply, error);
    }
  });

  app.post('/ai/chat', async (req, reply) => {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    const body = (req as FastifyRequest & { body: unknown }).body;
    let scope: AiImageAttachmentScope | null = null;
    let attachmentIds: string[] = [];
    try {
      const config = stampProjectId(await buildMerged(prisma, user.id), req);
      let requestBody: any = body;
      const messages = (body as { messages?: unknown } | undefined)?.messages;
      if (collectAttachmentPartIds(messages).length) {
        scope = await resolveAttachmentScope(req);
        attachmentIds = collectAttachmentPartIds(messages);
        const materialized = await materializeAttachmentParts(scope, messages);
        requestBody = { ...(body as Record<string, unknown>), messages: materialized.messages };
      }
      const content = await ai.chat(config, requestBody);
      return { content };
    } catch (error: any) {
      return sendError(reply, error);
    } finally {
      await cleanupAttachments(scope, attachmentIds);
    }
  });

  app.post('/ai/request-json', async (req, reply) => {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    const body = (req as FastifyRequest & { body: unknown }).body;
    let scope: AiImageAttachmentScope | null = null;
    let attachmentIds: string[] = [];
    try {
      const config = stampProjectId(await buildMerged(prisma, user.id), req);
      let requestBody: any = body;
      const messages = (body as { messages?: unknown } | undefined)?.messages;
      if (collectAttachmentPartIds(messages).length) {
        scope = await resolveAttachmentScope(req);
        attachmentIds = collectAttachmentPartIds(messages);
        const materialized = await materializeAttachmentParts(scope, messages);
        requestBody = { ...(body as Record<string, unknown>), messages: materialized.messages };
      }
      const result = await ai.requestJson(config, requestBody);
      return { result };
    } catch (error: any) {
      return sendError(reply, error);
    } finally {
      await cleanupAttachments(scope, attachmentIds);
    }
  });

  app.post('/ai/list-models', async (req, reply) => {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    const body = (req as FastifyRequest & { body: unknown }).body as any;
    try {
      // body 为表单 config 覆盖（含用户正要测试的真实 key/base_url）；缺省回落到存储配置。
      const config = stampProjectId(
        (body && (body.api_key || body.base_url)) ? body : await buildMerged(prisma, user.id),
        req,
      );
      return await ai.listModels(config);
    } catch (error: any) {
      return sendError(reply, error);
    }
  });

  app.post('/ai/test-image-model', async (req, reply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as any;
    try {
      // 表单 config（含真实 key）由前端提供；服务端只做代理测试，不落盘。
      return await ai.testImageModel(stampProjectId(body || {}, req));
    } catch (error: any) {
      return sendError(reply, error);
    }
  });

  // Jev 连通性测试：可用表单值（含待保存的真实 key）覆盖存储配置；服务端只代理测试，不落盘。
  app.post('/ai/test-jev', async (req, reply) => {
    const user = (req as FastifyRequest & { user: JwtPayload }).user;
    const body = ((req as FastifyRequest & { body: unknown }).body || {}) as Record<string, unknown>;
    try {
      const merged = await buildMerged(prisma, user.id);
      const baseUrl = String(body.baseUrl ?? body.base_url ?? body.jev_base_url ?? merged.jev_base_url ?? '').trim();
      const modelName = String(body.modelName ?? body.model_name ?? body.jev_model_name ?? merged.jev_model_name ?? '').trim();
      const apiKey = String(body.apiKey ?? body.api_key ?? body.jev_api_key ?? merged.jev_api_key ?? '').trim();
      let protocol = '';
      try {
        protocol = new URL(baseUrl).protocol;
      } catch {
        protocol = '';
      }
      if (protocol !== 'http:' && protocol !== 'https:') {
        return reply.code(400).send({ success: false, message: '请填写有效的 Jev Base URL（HTTP 或 HTTPS）' });
      }
      if (!modelName) {
        return reply.code(400).send({ success: false, message: '请填写 Jev 模型名称' });
      }
      if (!apiKey) {
        return reply.code(400).send({ success: false, message: '请填写 Jev API Key' });
      }
      const probability = await ai.requestJevNoul(
        { ...merged, jev_base_url: baseUrl, jev_model_name: modelName, jev_api_key: apiKey },
        {
          state: '本项目划分为两个独立采购包。',
          question: { instructions: '本项目是否划分为多个独立采购包？' },
        },
      );
      return { success: true, message: 'Jev 连接测试成功', probability };
    } catch (error: any) {
      req.log.warn({ err: error, userId: user.id }, 'ai/test-jev failed');
      return reply.code(502).send({ success: false, message: error?.message || 'Jev 连接测试失败' });
    }
  });
}
