// P1-2 系统字体：fc-list 输出解析与失败处理。
import assert from 'node:assert/strict';
import test from 'node:test';
import { listSystemFonts, parseFcListOutput } from './fonts';

test('parseFcListOutput：解析 family/style/file、拆分多别名并去重排序', () => {
  const stdout = [
    'Noto Sans CJK SC,思源黑体\tRegular\t/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    'Noto Sans CJK SC,思源黑体\tBold\t/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    'Noto Serif CJK SC\tRegular\t/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
    'DejaVu Sans\tBook\t/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '  \t  \t  ',
  ].join('\n');
  const result = parseFcListOutput(stdout);
  assert.deepEqual(result.families, ['DejaVu Sans', 'Noto Sans CJK SC', 'Noto Serif CJK SC', '思源黑体']);
  assert.equal(result.fonts.length, 4);
  const regular = result.fonts.find((font) => font.style === 'Regular' && font.family === 'Noto Sans CJK SC');
  assert.equal(regular?.file, '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc');
  const bold = result.fonts.find((font) => font.style === 'Bold' && font.family === 'Noto Sans CJK SC');
  assert.ok(bold);
});

test('listSystemFonts：调用 fc-list 并解析；不可用时抛出中文错误', async () => {
  let seenFile = '';
  let seenArgs: readonly string[] = [];
  const result = await listSystemFonts(async (file, args) => {
    seenFile = file;
    seenArgs = args;
    return { stdout: 'Source Han Sans SC\tRegular\t/usr/share/fonts/sourcehan.ttc\n', stderr: '' };
  });
  assert.equal(seenFile, 'fc-list');
  assert.ok(seenArgs.includes('%{family}\t%{style}\t%{file}\n'));
  assert.deepEqual(result.families, ['Source Han Sans SC']);
  assert.equal(result.fonts[0].style, 'Regular');

  await assert.rejects(
    () => listSystemFonts(async () => {
      throw new Error('spawn fc-list ENOENT');
    }),
    /无法枚举系统字体（fc-list 不可用或执行失败）：spawn fc-list ENOENT/,
  );
});
