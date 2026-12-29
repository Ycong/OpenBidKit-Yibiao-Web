// 把浏览器端离线 OCR 入口打包为单文件 ESM，供 ocrRuntime.ts 的本地 HTTP 服务提供给 Chromium。
// onnxruntime-web 运行库不打包进 bundle，而是运行时从 OCR 依赖包目录加载。
// 用法：cd server && npm run build:ocr-page
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const tsxRequire = createRequire(require.resolve('tsx'));
const esbuild = tsxRequire(tsxRequire.resolve('esbuild'));

const outfile = path.join(serverRoot, 'src/dual-layer-pdf/ocrPage.bundle.js');
const result = await esbuild.build({
  entryPoints: [path.join(serverRoot, 'src/dual-layer-pdf/ocrPage.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  minify: true,
  legalComments: 'none',
  write: false,
  logLevel: 'warning',
});
fs.writeFileSync(outfile, result.outputFiles[0].text);
console.log(`built ${path.relative(serverRoot, outfile)} (${(result.outputFiles[0].text.length / 1024).toFixed(1)} KB)`);
