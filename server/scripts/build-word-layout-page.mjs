// 把浏览器端 Word 布局测量入口打包为单文件 ESM，供 wordLayout.ts 的本地 HTTP 服务直接提供给 Chromium。
// 用法：cd server && npm run build:word-layout
// esbuild 通过 tsx 的依赖解析（tsx 是 server 直接依赖），无需单独安装。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const tsxRequire = createRequire(require.resolve('tsx'));
const esbuild = tsxRequire(tsxRequire.resolve('esbuild'));

const outfile = path.join(serverRoot, 'src/openxml/wordLayoutPage.bundle.js');
const result = await esbuild.build({
  entryPoints: [path.join(serverRoot, 'src/openxml/wordLayoutPage.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  minify: true,
  legalComments: 'none',
  write: false,
  // 布局包含仅 Node 路径才动态加载的内置模块，浏览器中不会执行到，保留动态 import 即可。
  external: ['fs', 'fs/promises', 'path', 'url', 'node:*'],
  logLevel: 'warning',
});
fs.writeFileSync(outfile, result.outputFiles[0].text);
console.log(`built ${path.relative(serverRoot, outfile)} (${(result.outputFiles[0].text.length / 1024 / 1024).toFixed(2)} MB)`);
