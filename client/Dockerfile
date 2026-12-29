# 前端镜像：Vite 构建静态资源 + Nginx 托管与 /api 反向代理
# 构建上下文为仓库根目录：docker build -f client/Dockerfile .

# ---------- 构建阶段 ----------
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# 先拷贝清单与补丁（postinstall 的 patch-package 需要 patches/ 存在）
COPY client/package.json client/package-lock.json ./
COPY client/patches ./patches

RUN npm ci --no-audit --no-fund

COPY client/ ./

RUN npm run build

# ---------- 运行阶段 ----------
FROM nginx:1.27-alpine AS runtime

COPY deploy/nginx/yibiao-web.docker.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
