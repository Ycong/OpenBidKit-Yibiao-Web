import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { createInspectImageTool, inspectBlindCheckImage } from './imageInspect';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as new () => {
  addFile(name: string, data: Buffer): void;
  writeZip(target: string): void;
};
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8M6//HwAChwF0s0lPzQAAAABJRU5ErkJggg==', 'base64');

let tempDir = '';
let docxPath = '';

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-image-inspect-test-'));
  docxPath = path.join(tempDir, 'sample.docx');
  const zip = new AdmZip();
  zip.addFile('word/media/image1.png', TINY_PNG);
  zip.writeZip(docxPath);
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

test('inspect-image: 读取 docx 图片交给多模态模型并返回画面描述', async () => {
  const requests: any[] = [];
  const answer = await inspectBlindCheckImage({
    workspaceDir: tempDir,
    docxPath,
    image: { id: 'img1', part: 'word/media/image1.png', name: '企业徽标' },
    question: '是否是彩色徽标',
    chat: async (request) => {
      requests.push(request);
      return '图片中有红色徽标和“示例公司”文字。';
    },
  });
  assert.match(answer, /img1（word\/media\/image1\.png）/);
  assert.match(answer, /示例公司/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].logTitle, '暗标图片复核');
  assert.equal(requests[0].messages[1].content[0].type, 'text');
  assert.match(requests[0].messages[1].content[0].text, /是否是彩色徽标/);
  const imagePart = requests[0].messages[1].content[1];
  assert.equal(imagePart.type, 'local_image');
  assert.match(imagePart.path, /图片[\\/]img1\.png$/);
  await fs.access(imagePart.path);
});

test('inspect-image: 文本框/图形与不可查看格式明确报错', async () => {
  const chat = async () => '不应调用';
  await assert.rejects(
    inspectBlindCheckImage({ workspaceDir: tempDir, docxPath, image: { id: 'img2' }, chat }),
    /文本框或图形/,
  );
  await assert.rejects(
    inspectBlindCheckImage({ workspaceDir: tempDir, docxPath, image: { id: 'img3', part: 'word/media/image3.emf' }, chat }),
    /无法查看画面/,
  );
});

test('inspect-image: Pi 动态工具按 image 编号查看并返回文本结果', async () => {
  const tool = createInspectImageTool({
    Type: { Object: (value: unknown) => value, String: () => ({}), Optional: <T>(value: T) => value } as never,
    workspaceDir: tempDir,
    docxPath,
    images: [{ id: 'img1', part: 'word/media/image1.png' }],
    chat: async () => '图中没有文字。',
  });
  const execute = tool.execute as (toolCallId: string, params: unknown, signal?: AbortSignal) => Promise<any>;
  const result = await execute('call-1', { image: 'img1' });
  assert.match(result.content[0].text, /图中没有文字/);
  assert.equal(result.details.image, 'img1');
  await assert.rejects(execute('call-2', { image: 'img9' }), /找不到图片 img9/);
});
