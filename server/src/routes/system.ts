// 系统信息路由（受保护，登录可用）：容器字体枚举，供模板设置页字体下拉。
import type { FastifyInstance, FastifyPluginOptions } from 'fastify';
import { listSystemFonts, type SystemFontsResult } from '../system/fonts';

export interface SystemRoutesOptions extends FastifyPluginOptions {
  listSystemFonts?: () => Promise<SystemFontsResult>;
}

export async function systemRoutes(app: FastifyInstance, opts: SystemRoutesOptions): Promise<void> {
  const listFonts = opts.listSystemFonts || listSystemFonts;
  app.get('/system/fonts', async (_req, reply) => {
    try {
      return await listFonts();
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法枚举系统字体';
      return reply.code(503).send({ error: message });
    }
  });
}
