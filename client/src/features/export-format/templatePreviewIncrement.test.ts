import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_EXPORT_FORMAT } from '../../shared/types/exportFormat';
import { buildTemplatePreviewIncrement, TEMPLATE_PREVIEW_SAMPLE_HTML } from './templatePreviewIncrement';

test('模板 Word 预览样张包含导出模板约定结构和六级标题', () => {
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /data-yb-export-template="true"/);
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /data-yb-export-page-template="true"/);
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /<h1 data-yb-outline-number="1">/);
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /<h6 data-yb-outline-number="1\.1\.1\.1\.1\.1">/);
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /<table><thead>/);
  assert.match(TEMPLATE_PREVIEW_SAMPLE_HTML, /<h1 data-yb-outline-number="2">/);
});

test('模板配置变化时增量 signature 同步变化', () => {
  const base = buildTemplatePreviewIncrement(DEFAULT_EXPORT_FORMAT);
  const changed = buildTemplatePreviewIncrement({
    ...DEFAULT_EXPORT_FORMAT,
    page: { ...DEFAULT_EXPORT_FORMAT.page, margin_top_cm: DEFAULT_EXPORT_FORMAT.page.margin_top_cm + 1 },
  });
  assert.match(base.signature, /data-yb-export-template/);
  assert.equal(base.exportFormat.template_name, '');
  assert.notEqual(base.signature, changed.signature);
});
