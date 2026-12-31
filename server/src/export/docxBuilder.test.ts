import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildDocxResult } from './docxBuilder';
import { closeImageRenderer, isImageRendererAvailable } from '../illustration/render';

// 64x40 纯色 PNG（与 images.test.ts 同源测试数据）
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWUlEQVR4nO3PUQkAIBTAwFfESuY3jiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBTgaetaxwK1gAAAAASUVORK5CYII=';

function readZipEntry(buffer: Buffer, entryName: string): string {
  let offset = 0;
  while (offset + 30 < buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.slice(nameStart, nameStart + fileNameLength).toString('utf8');
    const dataStart = nameStart + fileNameLength + extraLength;
    const data = buffer.slice(dataStart, dataStart + compressedSize);
    if (name === entryName) {
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`Unsupported zip compression method: ${method}`);
    }
    offset = dataStart + compressedSize;
  }
  return '';
}

test('技术方案导出对投标主体替换结果插入核对批注', async () => {
  const result = await buildDocxResult({
    project_name: '批注测试项目',
    subject_replacement_comment_terms: ['湖南金盾信息评估中心有限公司'],
    outline: [{
      id: '1',
      title: '服务方案',
      content: '湖南金盾信息评估中心有限公司将按要求完成服务。',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const commentsXml = readZipEntry(result.buffer, 'word/comments.xml');
  assert.match(documentXml, /<w:commentReference/);
  assert.match(commentsXml, /请核对代称替换是否正确/);
});

test('HTML 表格数字序号首行不会被误设为表头', async () => {
  const result = await buildDocxResult({
    project_name: '跨页表格测试',
    outline: [{
      id: '1',
      title: '系统范围',
      content: '<table><tr><td>1</td><td>互联网医院</td><td>三级</td></tr><tr><td>2</td><td>HIS系统</td><td>三级</td></tr></table>',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const firstRow = documentXml.match(/<w:tr[\s\S]*?<\/w:tr>/)?.[0] || '';
  assert.match(firstRow, /互联网医院/);
  assert.doesNotMatch(firstRow, /<w:shd[^>]*w:fill="EEF5FF"/);
});

test('HTML 表格显式 th 仍使用表头样式', async () => {
  const result = await buildDocxResult({
    project_name: '显式表头测试',
    outline: [{
      id: '1',
      title: '系统范围',
      content: '<table><tr><th>序号</th><th>系统名称</th><th>系统等级</th></tr><tr><td>1</td><td>互联网医院</td><td>三级</td></tr></table>',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const firstRow = documentXml.match(/<w:tr[\s\S]*?<\/w:tr>/)?.[0] || '';
  assert.match(firstRow, /系统名称/);
  assert.match(firstRow, /<w:shd[^>]*w:fill="EEF5FF"/);
});

test('工程附表导出按 appendix-specs 恢复行/列合并并保留当前正文文本', async () => {
  const result = await buildDocxResult({
    project_name: '附表合并测试',
    appendix_specs: {
      'app-1': {
        node_id: 'app-1',
        original_title: '附表一 设备表',
        raw_text: '附表一 设备表',
        tables_2d: [{
          rows: [
            [{ text: '序号', rowspan: 1, colspan: 1 }, { text: '设备名称', rowspan: 1, colspan: 2 }],
            [{ text: '1', rowspan: 2, colspan: 1 }, { text: '挖掘机', rowspan: 1, colspan: 1 }, { text: '2', rowspan: 1, colspan: 1 }],
            [{ text: '装载机', rowspan: 1, colspan: 1 }, { text: '1', rowspan: 1, colspan: 1 }],
            [{ text: '合计', rowspan: 1, colspan: 1 }, { text: '—', rowspan: 1, colspan: 2 }],
          ],
          logical_col_count: 3,
          header_row_count: 1,
          has_total_row: true,
        }],
      },
    },
    outline: [{
      id: 'app-1',
      title: '拟投入本工程的主要施工设备表',
      content: '| 序号 | 设备名称 | 规格型号 |\n| --- | --- | --- |\n| 1 | 挖掘机 | 2 |\n| 2 | 装载机 | 1 |\n| 合计 | — |  |',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(documentXml, /<w:gridSpan w:val="2"\/>/);
  assert.match(documentXml, /<w:vMerge w:val="restart"\/>/);
  const headerRow = documentXml.match(/<w:tr[\s\S]*?<\/w:tr>/)?.[0] || '';
  assert.match(headerRow, /设备名称/);
  assert.match(headerRow, /规格型号/);
  assert.match(documentXml, /装载机/);
  assert.match(documentXml, /合计/);
  assert.equal(result.warnings.length, 0, result.warnings.join('；'));
});

test('工程附表与当前表格结构不一致时安全回退并告警', async () => {
  const result = await buildDocxResult({
    project_name: '附表结构回退测试',
    appendix_specs: {
      'app-1': {
        node_id: 'app-1',
        original_title: '附表一 设备表',
        raw_text: '附表一 设备表',
        tables_2d: [{
          rows: [[{ text: '序号', rowspan: 1, colspan: 1 }]],
          logical_col_count: 2,
          header_row_count: 1,
          has_total_row: false,
        }],
      },
    },
    outline: [{
      id: 'app-1',
      title: '设备表',
      content: '| 序号 | 名称 |\n| --- | --- |\n| 1 | 挖掘机 |',
    }],
  });
  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(documentXml, /挖掘机/);
  assert.ok(result.warnings.some((warning) => warning.includes('与原表结构不一致') && warning.includes('未应用原表合并结构')));
});

test('yibiao-asset:// 配图按 base_dir 解析并嵌入 Word', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-export-asset-'));
  try {
    const dir = path.join(workspaceDir, 'generated-images');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'demo.png'), Buffer.from(PNG_BASE64, 'base64'));

    const result = await buildDocxResult({
      project_name: '配图测试',
      base_dir: workspaceDir,
      outline: [{
        id: '1',
        title: '系统架构',
        content: '![系统架构图](yibiao-asset://generated-images/demo.png)\n\n图：系统架构图',
      }],
    });

    const documentXml = readZipEntry(result.buffer, 'word/document.xml');
    assert.match(documentXml, /<w:drawing/);
    assert.match(documentXml, /图：系统架构图/);
    assert.equal(result.warnings.some((warning) => warning.includes('图片无法导出')), false);
    assert.equal(result.warnings.length, 0, `不应出现导出告警：${result.warnings.join('；')}`);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('layoutCheck 试导出为图片段落写入不可见书签并返回 layoutSources', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-export-layout-'));
  try {
    const dir = path.join(workspaceDir, 'generated-images');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'demo.png'), Buffer.from(PNG_BASE64, 'base64'));

    const result = await buildDocxResult({
      project_name: '留白书签测试',
      base_dir: workspaceDir,
      outline: [{
        id: '1',
        title: '系统架构',
        content: '前文段落。\n\n![系统架构图](yibiao-asset://generated-images/demo.png)\n\n图：系统架构图',
      }],
    }, { layoutCheck: true });

    assert.deepEqual(result.layoutSources, [{
      name: 'yb_layout_0',
      section_id: '1',
      image: true,
      image_src: 'yibiao-asset://generated-images/demo.png',
      image_alt: '系统架构图',
      image_ordinal: 1,
    }]);
    const documentXml = readZipEntry(result.buffer, 'word/document.xml');
    assert.match(documentXml, /w:name="yb_layout_0"/);
    assert.match(documentXml, /<w:drawing/);
    assert.equal(result.warnings.length, 0, `不应出现导出告警：${result.warnings.join('；')}`);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('Mermaid 代码块本地渲染并嵌入 Word', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const previousDataDir = process.env.YIBIAO_DATA_DIR;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-mermaid-cache-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const result = await buildDocxResult({
      project_name: 'Mermaid 测试',
      outline: [{
        id: '1',
        title: '实施流程',
        content: '```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n```',
      }],
    });

    const documentXml = readZipEntry(result.buffer, 'word/document.xml');
    assert.match(documentXml, /<w:drawing/);
    assert.equal(result.warnings.some((warning) => warning.includes('Mermaid 图无法导出')), false);
    const cacheDir = path.join(dataDir, 'shared', 'mermaid-cache');
    assert.ok(fs.readdirSync(cacheDir).some((file) => file.endsWith('.png')), '渲染结果应写入本地缓存');
  } finally {
    if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('plain 样式页眉页脚保持纯文本段落（不生成装饰图）', async () => {
  const result = await buildDocxResult({
    project_name: '页眉测试',
    export_format: {
      page: {
        paper_size: 'a4', orientation: 'portrait',
        margin_top_cm: 2, margin_bottom_cm: 2, margin_left_cm: 2, margin_right_cm: 2,
        header_enabled: true, header_text: '测试页眉', header_footer_style: 'plain',
        footer_enabled: true, footer_text: '测试页脚', footer_distance_cm: 1.75,
        page_number_enabled: true, page_number_format: '第{page}页',
      },
    },
    outline: [{ id: '1', title: '正文', content: '正文内容' }],
  });
  const headerXml = readZipEntry(result.buffer, 'word/header1.xml');
  const footerXml = readZipEntry(result.buffer, 'word/footer1.xml');
  assert.match(headerXml, /测试页眉/);
  assert.doesNotMatch(headerXml, /<w:drawing/);
  assert.match(footerXml, /测试页脚/);
  assert.match(footerXml, /<w:instrText[^>]*>\s*PAGE/);
});

test('装饰样式页眉页脚栅格化装饰图、锚定文字框并让开正文边距', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  try {
    const result = await buildDocxResult({
      project_name: '装饰页眉测试',
      export_format: {
        page: {
          paper_size: 'a4', orientation: 'portrait',
          margin_top_cm: 0.5, margin_bottom_cm: 0.5, margin_left_cm: 2, margin_right_cm: 2,
          header_enabled: true, header_text: '装饰页眉', header_footer_style: 'band', header_badge_text: '金盾',
          footer_enabled: true, footer_text: '装饰页脚', footer_distance_cm: 1.75,
          page_number_enabled: true, page_number_format: '第{page}页',
        },
      },
      outline: [{ id: '1', title: '正文', content: '正文内容' }],
    });
    const headerXml = readZipEntry(result.buffer, 'word/header1.xml');
    const footerXml = readZipEntry(result.buffer, 'word/footer1.xml');
    const documentXml = readZipEntry(result.buffer, 'word/document.xml');

    // 页眉：装饰图（behindDoc 浮动）+ 徽标/标题两个锚定文本框
    assert.match(headerXml, /<w:drawing>/);
    assert.match(headerXml, /behindDoc="1"/);
    assert.match(headerXml, /<wps:txbx>/);
    assert.match(headerXml, /装饰页眉/);
    assert.match(headerXml, /金盾/);
    // 页脚：装饰图 + PAGE 域 + 页脚文字
    assert.match(footerXml, /<w:drawing>/);
    assert.match(footerXml, /<w:instrText[^>]*>\s*PAGE/);
    assert.match(footerXml, /装饰页脚/);
    // 页边距让开装饰带：band 页眉 1.35cm + 0.15 预算 + 0.15 净空 = 1.65cm = 936 twips（配置 0.5cm 被抬升）
    const topMargin = Number(documentXml.match(/<w:pgMar[^>]*w:top="(\d+)"/)?.[1] || 0);
    assert.ok(topMargin >= 936, `上边距应让开页眉装饰带，实际 ${topMargin} twips`);
  } finally {
    await closeImageRenderer();
  }
});
