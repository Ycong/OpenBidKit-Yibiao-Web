import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OpenXmlHelperService } from '../openxml/service';
import type { WordLayoutMeasurer } from '../openxml/wordLayout';
import { fillExportPageNumbers, type FillExportPageNumbersArgs } from './pageNumbers';

function fakeService(record: Array<{ bytes: Buffer; pageNumbers: Record<string, string> | null; pageRefs: Record<string, string> | null }>): OpenXmlHelperService {
  return {
    async fillTocPageNumbers(_workspaceDir: string, bytes: Buffer, pageNumbers: Record<string, string> | null, pageRefs: Record<string, string> | null = null) {
      record.push({ bytes, pageNumbers, pageRefs });
      if (bytes.toString() === 'full') return { bytes: Buffer.from('full-filled'), missingCount: 0, refMissingCount: 0 };
      return { bytes: Buffer.from(`toc-filled-${record.length}`), missingCount: 0, refMissingCount: 0 };
    },
  } as unknown as OpenXmlHelperService;
}

const toc = { entries: [
  { bookmark: '_TocA', afterToc: false },
  { bookmark: '_TocB', afterToc: true },
] };
const pageRefs = { anchors: [{ bookmark: '_YbP1', afterToc: true }] };

function baseArgs(record: Array<{ bytes: Buffer; pageNumbers: Record<string, string> | null; pageRefs: Record<string, string> | null }>, createMeasurer: FillExportPageNumbersArgs['createMeasurer']): FillExportPageNumbersArgs {
  return {
    bytes: Buffer.from('full'),
    toc,
    pageRefs,
    tocOnlyBytes: Buffer.from('toc'),
    workspaceDir: '/tmp/ws',
    service: fakeService(record),
    createMeasurer,
  };
}

test('fillExportPageNumbers: 测量整本与目录小文档，按页差调整 afterToc 条目并回填', async () => {
  const record: Array<{ bytes: Buffer; pageNumbers: Record<string, string> | null; pageRefs: Record<string, string> | null }> = [];
  let tocMeasureCalls = 0;
  const measurer: WordLayoutMeasurer = {
    async readWordPageAnchors(bytes: Buffer, prefix: string) {
      const text = bytes.toString();
      if (text === 'full') {
        assert.equal(prefix, '_');
        return {
          pageCount: 6,
          pages: [1, 2, 3, 4, 5, 6],
          destinations: [['_TocA', 1], ['_TocB', 4], ['_YbP1', 5]] as Array<[string, number]>,
        };
      }
      assert.equal(prefix, '_Toc');
      tocMeasureCalls += 1;
      // 首次目录小文档 2 页；回填后复测 1 页 → delta=1；之后稳定在 1 页。
      return { pageCount: tocMeasureCalls === 1 ? 2 : 1, pages: [1, 2], destinations: [] };
    },
    async close() {},
  };
  const result = await fillExportPageNumbers(baseArgs(record, async () => measurer));
  assert.equal(result.measured, true);
  assert.equal(result.bytes.toString(), 'full-filled');
  assert.equal(record.length, 3); // 2 次目录小文档回填 + 1 次整本回填
  assert.deepEqual(record[0].pageNumbers, { _TocA: '2', _TocB: '5' });
  assert.equal(record[0].pageRefs, null);
  assert.deepEqual(record[1].pageNumbers, { _TocA: '2', _TocB: '4' });
  assert.equal(record[1].pageRefs, null);
  assert.deepEqual(record[2].pageNumbers, { _TocA: '2', _TocB: '4' });
  assert.deepEqual(record[2].pageRefs, { _YbP1: '5' });
  assert.ok(result.warnings.some((warning) => warning.includes('目录页码已按浏览器 Word 布局测量回填')));
  assert.ok(result.warnings.some((warning) => warning.includes('页码引用已按浏览器 Word 布局测量回填')));
});

test('fillExportPageNumbers: 测量失败时留空页码并提示在 Word 更新域', async () => {
  const record: Array<{ bytes: Buffer; pageNumbers: Record<string, string> | null; pageRefs: Record<string, string> | null }> = [];
  const result = await fillExportPageNumbers(baseArgs(record, async () => {
    throw new Error('Chromium 启动失败');
  }));
  assert.equal(result.measured, false);
  assert.equal(record.length, 1);
  assert.equal(record[0].bytes.toString(), 'full');
  assert.deepEqual(record[0].pageNumbers, {});
  assert.deepEqual(record[0].pageRefs, {});
  assert.ok(result.warnings.some((warning) => warning.includes('目录页码未能自动测量')));
  assert.ok(result.warnings.some((warning) => warning.includes('页码引用未能自动测量')));
});

test('fillExportPageNumbers: 没有目录条目与页码锚点时不启动测量', async () => {
  const record: Array<{ bytes: Buffer; pageNumbers: Record<string, string> | null; pageRefs: Record<string, string> | null }> = [];
  const result = await fillExportPageNumbers({
    ...baseArgs(record, async () => { throw new Error('不应启动测量'); }),
    toc: { entries: [] },
    pageRefs: { anchors: [] },
  });
  assert.equal(result.measured, false);
  assert.equal(record.length, 0);
  assert.equal(result.bytes.toString(), 'full');
});
