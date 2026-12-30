# 服务端镜像：Node 22 + pnpm 12 + Prisma + Playwright Chromium（配图 / Mermaid 本地渲染）
# 构建上下文为仓库根目录：docker build -f server/Dockerfile .

# ---------- 构建阶段：安装依赖、生成 Prisma Client ----------
FROM node:22-bookworm-slim AS builder

# 使用北大镜像源加速 apt（Debian bookworm；security 与主源同域）
RUN sed -i 's|http://deb.debian.org|http://mirrors.pku.edu.cn|g; s|http://security.debian.org|http://mirrors.pku.edu.cn|g' /etc/apt/sources.list.d/debian.sources

# better-sqlite3 等原生模块在缺少预编译包时需要编译工具链
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.31.0

WORKDIR /app

# 先只拷贝清单，利用镜像层缓存
COPY server/package.json server/pnpm-lock.yaml ./

# pnpm 12 默认拦截依赖构建脚本，需显式放行（与本地安装一致）
RUN pnpm install --frozen-lockfile \
      --allow-build=@prisma/client \
      --allow-build=@prisma/engines \
      --allow-build=@google/genai \
      --allow-build=better-sqlite3 \
      --allow-build=esbuild \
      --allow-build=prisma \
      --allow-build=protobufjs

COPY server/prisma ./prisma
COPY server/tsconfig.json ./
COPY server/src ./src

RUN ./node_modules/.bin/prisma generate

# ---------- 运行阶段：精简系统依赖 + 中文字体 + Chromium ----------
FROM node:22-bookworm-slim AS runtime

# 安装 LibreOffice Writer（Word→PDF 转换需要；默认开启以支持 docx/doc/wps 输入）。
# 仅处理 PDF 输入、希望减小镜像体积时可传 --build-arg INSTALL_LIBREOFFICE=false 关闭。
ARG INSTALL_LIBREOFFICE=true

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    YIBIAO_DATA_DIR=/app/data \
    YIBIAO_OPENXML_HELPER_PATH=/app/vendor/openxml-tools/openxmlhelper \
    YIBIAO_MUTOOL_PATH=/app/vendor/mutool/mutool \
    HOST=0.0.0.0 \
    PORT=3000 \
    NODE_ENV=production

# 使用北大镜像源加速 apt
RUN sed -i 's|http://deb.debian.org|http://mirrors.pku.edu.cn|g; s|http://security.debian.org|http://mirrors.pku.edu.cn|g' /etc/apt/sources.list.d/debian.sources

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates tini libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 拷贝依赖（node_modules 内包含 .bin 符号链接与 Prisma 生成产物）
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json

# Chromium 系统运行库（libnss3 / libatk / libgbm 等），由 playwright 自动匹配安装
RUN node ./node_modules/playwright-core/cli.js install-deps chromium

# 安装与 playwright-core 版本匹配的 Chromium（不随 npm 包下载，必须显式安装）
RUN node ./node_modules/playwright-core/cli.js install chromium \
    && chmod -R a+rX /ms-playwright

# 中文字体：否则渲染出的配图 / Mermaid 图中文字符为方框
# ripgrep / fd-find / jq：Agent 运行时（pi / opencode）依赖的系统工具，缺失时会降级
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk fonts-noto-color-emoji fonts-dejavu-core fonts-liberation ripgrep jq fd-find \
    && fc-cache -f \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/*

RUN if [ "$INSTALL_LIBREOFFICE" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends libreoffice-writer \
      && rm -rf /var/lib/apt/lists/*; \
    fi

# 源码与 Prisma schema 放在浏览器层之后：日常改服务端代码不会触发 Chromium 重新下载
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/src ./src

# 内置 Linux 工具二进制（不提交 git，部署时由 rsync 放入 server/vendor/）：
#  - openxml-tools/openxmlhelper：商务标成册导出 / 商务模板抽章与字段回填（stdio JSON 协议）
#  - mutool/mutool：文字版 PDF 招标文件预转 Word（商务模板提取用）
COPY server/vendor ./vendor
RUN chmod +x /app/vendor/openxml-tools/openxmlhelper /app/vendor/mutool/mutool 2>/dev/null || true

COPY server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# 运行数据目录（工作区、生成图片、Mermaid 缓存等）
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
