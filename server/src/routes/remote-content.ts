import type { FastifyInstance, FastifyPluginOptions } from 'fastify';
import {
  loadRemoteContent,
  type RemoteChangelog,
  type RemoteNotice,
  type RemoteResource,
} from '../remote-content/service';
import { loadNoticeImage, verifyNoticeMediaToken, withProxiedNoticeMedia } from '../remote-content/mediaCache';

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
      // 图片公告改写为受控代理地址（带短期签名），浏览器 <img> 可直接加载且无需 Authorization 头。
      const now = Date.now();
      return {
        notices: result.data.map((notice) => withProxiedNoticeMedia(notice, now)),
        stale: result.stale,
        fetchedAt: result.fetchedAt,
      };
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

// 公告图片代理：公开路由，但仅接受由公告接口签发的短期令牌，且只代理当前 notices 中的图片公告。
// 不能放进受保护路由：浏览器 <img src> 不会携带 Authorization: Bearer 头。
export async function remoteContentMediaRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  app.get('/remote-content/notices/:noticeId/media', async (req, reply) => {
    const noticeId = String((req.params as { noticeId?: string } | undefined)?.noticeId || '');
    const token = String((req.query as { token?: unknown } | undefined)?.token || '');
    const verifiedId = verifyNoticeMediaToken(token);
    if (!verifiedId || verifiedId !== noticeId) {
      return reply.code(403).send({ error: '公告图片访问令牌无效或已过期' });
    }
    try {
      const result = await loadRemoteContent<RemoteNotice[]>('notices');
      const notice = result.data.find((item) => item.id === noticeId);
      if (!notice || notice.noticeType !== 'image' || !notice.media) {
        return reply.code(404).send({ error: '公告图片不存在' });
      }
      const image = await loadNoticeImage(notice);
      return reply
        .header('Content-Type', image.contentType)
        .header('Content-Length', String(image.buffer.length))
        .header('Cache-Control', 'private, max-age=300')
        .header('X-Notice-Media-Cache', image.fromCache ? 'hit' : 'miss')
        .send(image.buffer);
    } catch (error) {
      app.log.warn({ err: error, noticeId }, 'remote notice image unavailable');
      return reply.code(502).send({ error: '公告图片暂时无法读取，请稍后重试' });
    }
  });
}
