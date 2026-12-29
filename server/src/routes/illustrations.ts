// 配图资产读取路由（受保护、项目作用域——requireProject 挂 req.projectId）。
// GET /api/illustrations/:bucket/:file → 返回生成图/导入图字节；供前端预览把 yibiao-asset:// 引用映射为可加载 URL。
// 与导出链路共用同一套目录约定：<workspace>/<bucket>/<file>。
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import { getProjectId } from '../auth/middleware';
import { createWorkspacePaths } from '../document/paths';
import { buildAssetUrl, resolveAssetImagePath, type AssetBucket } from '../illustration/assets';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
};

function isAssetBucket(value: string): value is AssetBucket {
  return value === 'generated-images' || value === 'imported-images';
}

export async function illustrationRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  app.get('/illustrations/:bucket/:file', async (req: FastifyRequest, reply: FastifyReply) => {
    const { bucket, file } = (req as FastifyRequest & { params: { bucket: string; file: string } }).params;
    if (!isAssetBucket(bucket)) {
      return reply.code(400).send({ error: '无效的配图目录' });
    }
    // 只允许单层文件名，拒绝路径分隔符与上级目录。
    if (!file || file !== path.basename(file) || file.includes('\\') || file.includes('..')) {
      return reply.code(400).send({ error: '无效的配图文件名' });
    }

    const workspaceDir = createWorkspacePaths(getProjectId(req)).workspaceDir;
    const absPath = resolveAssetImagePath(workspaceDir, buildAssetUrl(bucket, file));
    if (!absPath) {
      return reply.code(400).send({ error: '无效的配图路径' });
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return reply.code(404).send({ error: '配图不存在' });
    }
    if (!stat.isFile()) {
      return reply.code(404).send({ error: '配图不存在' });
    }

    const contentType = MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';
    return reply
      .header('Content-Type', contentType)
      .header('Content-Length', String(stat.size))
      .header('Cache-Control', 'private, max-age=3600')
      .send(fs.createReadStream(absPath));
  });
}
