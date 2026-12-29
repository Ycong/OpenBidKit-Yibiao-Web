#!/bin/sh
# 服务端容器入口：等待数据库 → 同步表结构 → 幂等种子 → 启动服务
set -e

echo "[entrypoint] applying database schema (prisma db push)..."
attempt=0
until ./node_modules/.bin/prisma db push --skip-generate; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "[entrypoint] prisma db push failed after ${attempt} attempts" >&2
    exit 1
  fi
  echo "[entrypoint] database not ready (attempt ${attempt}), retrying in 2s..."
  sleep 2
done

echo "[entrypoint] seeding default administrator and prompts..."
./node_modules/.bin/tsx src/db/seed.ts

echo "[entrypoint] seeding built-in docs..."
./node_modules/.bin/tsx prisma/seed-docs.ts

echo "[entrypoint] starting server..."
exec ./node_modules/.bin/tsx src/index.ts
