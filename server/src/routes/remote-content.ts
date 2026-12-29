import type { FastifyInstance, FastifyPluginOptions } from 'fastify';
import {
  loadRemoteContent,
  type RemoteChangelog,
  type RemoteNotice,
  type RemoteResource,
} from '../remote-content/service';

// 受保护路由（需登录，非项目作用域）：远端公告、更新日志、精选资源。
// 桌面客户端原本由 Renderer 直连公共接口；Web 版改由服务端代理，统一缓存与失败降级。
// 数据只读，不提供写入/安装/上报接口。
//   GET /api/remote-content/notices            → { notices, stale, fetchedAt }
//   GET /api/remote-content/notices/latest     → { latestUpdatedAt, stale, fetchedAt }
//   GET /api/remote-content/changelogs         → { changelogs, stale, fetchedAt }
//   GET /api/remote-content/changelogs/latest  → { latestPublishedAt, stale, fetchedAt }
//   GET /api/remote-content/resources?q=       → { resources, stale, fetchedAt }
const UNAVAILABLE_MESSAGE = '远端内容服务暂不可用，请稍后重试';

export async function remoteContentRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  // 远端内容本身由服务端缓存并带 stale 标记，浏览器/中间代理不再二次缓存，避免读到旧结果。
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.get('/remote-content/notices', async (_req, reply) => {
    try {
      const result = await loadRemoteContent<RemoteNotice[]>('notices');
      return { notices: result.data, stale: result.stale, fetchedAt: result.fetchedAt };
    } catch (error) {
      app.log.warn({ err: error }, 'remote notices unavailable');
      return reply.code(502).send({ error: UNAVAILABLE_MESSAGE });
    }
  });

  app.get('/remote-content/notices/latest', async (_req, reply) => {
    try {
      const result = await loadRemoteContent<string>('notices-latest');
      return { latestUpdatedAt: result.data, stale: result.stale, fetchedAt: result.fetchedAt };
    } catch (error) {
      app.log.warn({ err: error }, 'remote notice latest unavailable');
      return reply.code(502).send({ error: UNAVAILABLE_MESSAGE });
    }
  });

  app.get('/remote-content/changelogs', async (_req, reply) => {
    try {
      const result = await loadRemoteContent<RemoteChangelog[]>('changelogs');
      return { changelogs: result.data, stale: result.stale, fetchedAt: result.fetchedAt };
    } catch (error) {
      app.log.warn({ err: error }, 'remote changelogs unavailable');
      return reply.code(502).send({ error: UNAVAILABLE_MESSAGE });
    }
  });

  app.get('/remote-content/changelogs/latest', async (_req, reply) => {
    try {
      const result = await loadRemoteContent<string>('changelogs-latest');
      return { latestPublishedAt: result.data, stale: result.stale, fetchedAt: result.fetchedAt };
    } catch (error) {
      app.log.warn({ err: error }, 'remote changelog latest unavailable');
      return reply.code(502).send({ error: UNAVAILABLE_MESSAGE });
    }
  });

  app.get('/remote-content/resources', async (req, reply) => {
    const query = (req.query as { q?: unknown } | undefined)?.q;
    try {
      const result = await loadRemoteContent<RemoteResource[]>('resources', typeof query === 'string' ? query : '');
      return { resources: result.data, stale: result.stale, fetchedAt: result.fetchedAt };
    } catch (error) {
      app.log.warn({ err: error }, 'remote resources unavailable');
      return reply.code(502).send({ error: UNAVAILABLE_MESSAGE });
    }
  });
}
