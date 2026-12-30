// 管理员运维路由（在 index.ts 的 adminApp 内注册，requireAdmin preHandler 已挂）：
// GET  /api/admin/storage/usage → 数据目录分类用量
// POST /api/admin/storage/clean → 清理可再生产缓存/日志（agent-cache、ai-diagnostics）
import type { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import {
  STORAGE_CLEANABLE_CATEGORIES,
  cleanStorage,
  getStorageUsage,
} from '../admin/storage';
import { getDataDir } from '../document/paths';

export async function adminRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  app.get('/admin/storage/usage', async () => getStorageUsage(getDataDir()));

  app.post('/admin/storage/clean', async (req, reply) => {
    const body = ((req as FastifyRequest & { body: unknown }).body || {}) as { categories?: unknown };
    if (body.categories !== undefined && (!Array.isArray(body.categories) || body.categories.some((entry) => typeof entry !== 'string'))) {
      return reply.code(400).send({ success: false, message: 'categories 必须是字符串数组' });
    }
    const categories = Array.isArray(body.categories) ? body.categories.map((entry) => String(entry)) : undefined;
    const result = await cleanStorage(getDataDir(), categories);
    if (categories && categories.length && !result.cleaned.length) {
      return reply.code(400).send({
        success: false,
        message: `只能清理：${STORAGE_CLEANABLE_CATEGORIES.join('、')}`,
        ...result,
      });
    }
    return {
      success: true,
      message: result.cleaned.length ? `已清理 ${result.cleaned.join('、')}` : '没有可清理的内容',
      ...result,
    };
  });
}
