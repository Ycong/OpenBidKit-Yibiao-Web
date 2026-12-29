import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  BID_TEMPLATE_ATTACHMENT_MAX_BYTES,
  BID_TEMPLATE_ATTACHMENT_PREFIX,
  formatBidTemplateValidationErrors,
  normalizeBidTemplateFieldValues,
  readImageDimensions,
  reconcileEvidenceBindings,
  validateBidTemplateAttachmentImage,
  type BidTemplateEvidenceBinding,
} from './bidTemplateValidation';
import { createBidTemplateService } from './bidTemplate';
import type { BidTemplateFieldDefinition } from './bidTemplate';
import type { OpenXmlHelperService } from '../openxml/service';

// 1×1 透明 PNG（68 字节），用于附件上传/尺寸解析测试。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=',
  'base64',
);

const fields: BidTemplateFieldDefinition[] = [
  { id: 'f1', name: '投标方式', kind: 'choice', options: ['独立法人', '联合体'], fill_by: 'ai' },
  { id: 'f2', name: '企业规模', kind: 'select', options: ['中型', '小型', '微型'], fill_by: 'ai' },
  { id: 'f3', name: '营业执照', kind: 'attachment', fill_by: 'ai' },
  { id: 'f4', name: '项目名称', kind: 'text', fill_by: 'ai' },
  { id: 'f5', name: '评分页码', kind: 'text', fill_by: 'rule' },
  { id: 'f6', name: '新建规则表', kind: 'table', fill_by: 'rule' },
];

test('normalizeBidTemplateFieldValues: 五选一取值合法通过，含选填 blank 与附件路径校验', () => {
  const result = normalizeBidTemplateFieldValues(fields, [
    { id: 'f1', blank: true },
    { id: 'f2', option: '小型' },
    { id: 'f3', image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}1700000000000-abcdef12-营业执照.png` },
    { id: 'f4', value: ' 某项目 ' },
    { id: 'f5', value: '{{YBPAGE:node-1}}' },
  ], (storedName) => ({ exists: storedName.endsWith('营业执照.png'), size: 1024 }));
  assert.deepEqual(result.issues, []);
  assert.equal(result.filledCount, 5);
  assert.equal(result.blankCount, 1);
  assert.deepEqual(result.values, [
    { id: 'f1', blank: true },
    { id: 'f2', option: '小型' },
    { id: 'f3', image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}1700000000000-abcdef12-营业执照.png` },
    { id: 'f4', value: '某项目' },
    { id: 'f5', value: '{{YBPAGE:node-1}}' },
  ]);
});

test('normalizeBidTemplateFieldValues: 拒绝空白与取值并存、未知字段、重复字段、整表字段与规则字段留空', () => {
  const result = normalizeBidTemplateFieldValues(fields, [
    { id: 'f1', blank: true, value: '独立法人' },
    { id: 'f9', value: 'x' },
    { id: 'f4', value: 'A' },
    { id: 'f4', value: 'B' },
    { id: 'f6', value: '整表' },
    { id: 'f5', blank: true },
    { id: 'f2', option: '超大型' },
    { id: 'f3', image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}missing.png` },
  ], () => ({ exists: false }));
  // 第一次出现的 f4="A" 合法通过，第二次重复被拒。
  assert.deepEqual(result.values, [{ id: 'f4', value: 'A' }]);
  const blocking = result.issues.filter((issue) => issue.severity === 'blocking');
  const text = blocking.map((issue) => issue.message).join('\n');
  assert.match(text, /必须且只能填写/);
  assert.match(text, /模板字段不存在：f9/);
  assert.match(text, /重复提交/);
  assert.match(text, /是整表字段/);
  assert.match(text, /是规则表字段/);
  assert.match(text, /的选项不在模板可选值中：超大型/);
  assert.match(text, /的附件图片不存在/);
  assert.match(formatBidTemplateValidationErrors(result.issues), /校验未通过/);
  const invalidChoice = normalizeBidTemplateFieldValues(fields, [{ id: 'f1', selected: ['其他'] }], () => ({ exists: true, size: 1 }));
  assert.match(invalidChoice.issues[0].message, /的选项不在模板可选值中：其他/);
  const emptyValue = normalizeBidTemplateFieldValues(fields, [{ id: 'f4', value: '   ' }], () => ({ exists: true, size: 1 }));
  assert.match(emptyValue.issues[0].message, /的 value 不能为空/);
});

test('normalizeBidTemplateFieldValues: 附件路径越界/子目录/非图片扩展名/超限一律阻止', () => {
  const cases: Array<[string, RegExp]> = [
    ['/etc/passwd', /必须位于工作区/],
    [`${BID_TEMPLATE_ATTACHMENT_PREFIX}../secret.png`, /文件名不合法/],
    [`${BID_TEMPLATE_ATTACHMENT_PREFIX}sub/a.png`, /文件名不合法/],
    [`${BID_TEMPLATE_ATTACHMENT_PREFIX}a.txt`, /不是支持的图片格式/],
  ];
  for (const [image, pattern] of cases) {
    const result = normalizeBidTemplateFieldValues(fields, [{ id: 'f3', image }], (storedName) => ({ exists: storedName === 'a.png', size: 1 }));
    const blocking = result.issues.filter((issue) => issue.severity === 'blocking').map((issue) => issue.message).join('');
    assert.match(blocking, pattern, image);
    assert.equal(result.values.length, 0);
  }
  const tooLarge = normalizeBidTemplateFieldValues(fields, [{
    id: 'f3',
    image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}a.png`,
  }], () => ({ exists: true, size: BID_TEMPLATE_ATTACHMENT_MAX_BYTES + 1 }));
  assert.match(tooLarge.issues[0].message, /超过 .* 上限/);
});

test('附件上传校验：真实图片头与像素尺寸上限', () => {
  assert.deepEqual(readImageDimensions(TINY_PNG), { format: 'png', width: 1, height: 1 });
  assert.deepEqual(validateBidTemplateAttachmentImage('营业执照.png', TINY_PNG), { format: 'png', width: 1, height: 1 });
  assert.throws(() => validateBidTemplateAttachmentImage('假图片.png', Buffer.from([1, 2, 3])), /不是有效的图片文件/);
  assert.throws(() => validateBidTemplateAttachmentImage('脚本.sh', TINY_PNG), /仅支持上传图片/);
  assert.throws(() => validateBidTemplateAttachmentImage('empty.png', Buffer.alloc(0)), /内容为空/);
  // 伪造 PNG 头，声明 20000×10 像素，应被尺寸上限拦截。
  const oversized = Buffer.from(TINY_PNG);
  oversized.writeUInt32BE(20000, 16);
  oversized.writeUInt32BE(10, 20);
  assert.throws(() => validateBidTemplateAttachmentImage('big.png', oversized), /尺寸过大（20000×10）/);
  // 超过 10MB 阈值（仍为 PNG 头）被大小上限拦截。
  const huge = Buffer.alloc(BID_TEMPLATE_ATTACHMENT_MAX_BYTES + 1);
  TINY_PNG.copy(huge);
  assert.throws(() => validateBidTemplateAttachmentImage('huge.png', huge), /附件图片过大/);
});

test('reconcileEvidenceBindings: 保留与当前保存图片一致的绑定，移除改图/留空/清空后的绑定', () => {
  const binding = (fieldId: string, pathValue: string): BidTemplateEvidenceBinding => ({
    fieldId,
    library: 'company',
    itemId: 'item',
    fileId: 'file',
    path: pathValue,
    boundAt: '2026-12-29T00:00:00.000Z',
  });
  const keep = binding('f3', `${BID_TEMPLATE_ATTACHMENT_PREFIX}a.png`);
  const changed = binding('f4', `${BID_TEMPLATE_ATTACHMENT_PREFIX}b.png`);
  const cleared = binding('f5', `${BID_TEMPLATE_ATTACHMENT_PREFIX}c.png`);
  const blanked = binding('f6', `${BID_TEMPLATE_ATTACHMENT_PREFIX}d.png`);
  const reconciled = reconcileEvidenceBindings([keep, changed, cleared, blanked], [
    { id: 'f3', image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}a.png` },
    { id: 'f4', image: `${BID_TEMPLATE_ATTACHMENT_PREFIX}other.png` },
    { id: 'f5', value: 'x' },
    { id: 'f6', blank: true },
  ]);
  assert.deepEqual(reconciled.map((item) => item.fieldId), ['f3']);
});

test('saveBidTemplateAttachments: 批量上传多张图片，整批校验失败时不落盘', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-attachments-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
    } as unknown as OpenXmlHelperService;
    const svc = createBidTemplateService({ prisma: {} as never, openXml });
    const saved = await svc.saveBidTemplateAttachments(3, [
      { filename: '营业执照.png', buffer: TINY_PNG },
      { filename: '资质证书.jpg', buffer: TINY_PNG },
    ]);
    assert.equal(saved.attachments.length, 2);
    assert.equal(saved.attachments[0].name, '营业执照.png');
    assert.equal(saved.attachments[1].name, '资质证书.jpg');
    assert.equal(saved.attachments[0].size, TINY_PNG.length);
    const listed = await svc.listBidTemplateAttachments(3);
    assert.equal(listed.attachments.length, 2);
    // 第二批含坏图片：整批拒绝，不新增文件。
    await assert.rejects(
      () => svc.saveBidTemplateAttachments(3, [
        { filename: '合法.png', buffer: TINY_PNG },
        { filename: '坏图.png', buffer: Buffer.from('not an image') },
      ]),
      /不是有效的图片文件/,
    );
    const listedAfter = await svc.listBidTemplateAttachments(3);
    assert.equal(listedAfter.attachments.length, 2);
    await assert.rejects(
      () => svc.saveBidTemplateAttachments(3, []),
      /请选择要上传的图片文件/,
    );
    // 超过单批 12 张上限。
    await assert.rejects(
      () => svc.saveBidTemplateAttachments(3, Array.from({ length: 13 }, (_, index) => ({ filename: `${index}.png`, buffer: TINY_PNG }))),
      /一次最多上传 12 张图片/,
    );
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
