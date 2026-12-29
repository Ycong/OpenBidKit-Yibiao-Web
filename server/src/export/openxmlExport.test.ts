import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assembleWholeDocumentHtml, collectPageReferenceIds, toWorkspaceAssetRef } from './openxmlExport';

test('toWorkspaceAssetRef: yibiao-asset 协议转为工作区相对路径', () => {
  assert.equal(
    toWorkspaceAssetRef('yibiao-asset://generated-images/2026-12-29T03-00-00-000Z-abc.png'),
    'generated-images/2026-12-29T03-00-00-000Z-abc.png',
  );
  assert.equal(
    toWorkspaceAssetRef('yibiao-asset://generated-images/sub/%E5%9B%BE%201.png'),
    'generated-images/sub/图 1.png',
  );
  assert.equal(toWorkspaceAssetRef('images/fig1.png'), 'images/fig1.png');
  assert.equal(toWorkspaceAssetRef('yibiao-asset://generated-images/..%2F..%2Fsecret.png'), null);
  assert.equal(toWorkspaceAssetRef('https://example.com/a.png'), null);
  assert.equal(toWorkspaceAssetRef('data:image/png;base64,AAAA'), null);
});

test('assembleWholeDocumentHtml: 商务章节输出空 business section，技术正文转 HTML，目录输出 YIBIAOTOC', async () => {
  const outline = [
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
    {
      id: '2', title: '技术方案', children: [
        { id: '2.1', title: '总体设计', contentMode: 'ai-generate', content: '## 设计思路\n\n这是**正文**。\n\n![示意图](yibiao-asset://generated-images/fig1.png)' },
        { id: '2.2', title: '目录', contentMode: 'directory-generate' },
      ],
    },
  ];
  const assembled = await assembleWholeDocumentHtml(outline, { businessChapterIds: new Set(['1']) });
  assert.match(assembled.html, /<section data-yb-business-chapter="1" data-yb-business-level="1" data-yb-business-title="投标函" data-yb-outline-number="1" data-yb-anchor-start="" data-yb-anchor-end="" data-yb-export-template="true" data-yb-export-page-template="business"><\/section>/);
  assert.match(assembled.html, /<h1 data-yb-outline-number="2">技术方案<\/h1>/);
  assert.match(assembled.html, /<h2 data-yb-outline-number="2\.1">总体设计<\/h2>/);
  assert.match(assembled.html, /<strong>正文<\/strong>/);
  assert.match(assembled.html, /data-yb-asset-ref="generated-images\/fig1.png"/);
  assert.match(assembled.html, /data-yb-fit="contain"/);
  assert.doesNotMatch(assembled.html, /src="yibiao-asset/);
  assert.match(assembled.html, /<p>YIBIAOTOC<\/p>/);
  assert.equal(assembled.tocId, '2.2');
  assert.deepEqual(assembled.businessChapterIds, ['1']);
  assert.equal(assembled.leafCount, 3);
  assert.match(assembled.html, /data-yb-export-page-template="true"/);
});

test('assembleWholeDocumentHtml: 已生成的商务表格正文渲染为表格而非待填写占位', async () => {
  const outline = [
    {
      id: '1', title: '技术要求点对点应答表', contentMode: 'rule-page',
      content: '| 序号 | 评审因素/条款 | 招标要求 | 响应说明 | 页码 |\n| --- | --- | --- | --- | --- |\n| 1 | 实施方案 | 提供实施方案 | 完全响应 | 【待填写：页码】 |',
    },
    { id: '2', title: '未生成的商务章节', contentMode: 'template-fill' },
  ];
  const assembled = await assembleWholeDocumentHtml(outline);
  assert.match(assembled.html, /<table>/);
  assert.match(assembled.html, /完全响应/);
  assert.match(assembled.html, /【待填写：页码】/);
  assert.match(assembled.html, /未生成的商务章节<\/h1>\n<p><em>【待填写】本节内容待补充<\/em><\/p>/);
});

test('assembleWholeDocumentHtml: 未抽取商务模板的非正文叶子输出待填写占位并告警', async () => {
  const outline = [
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
    { id: '2', title: '空正文小节', contentMode: 'ai-generate' },
  ];
  const assembled = await assembleWholeDocumentHtml(outline, { businessChapterIds: new Set() });
  assert.match(assembled.html, /【待填写】本节内容待补充/);
  assert.match(assembled.html, /【待填写】本节正文尚未生成/);
  assert.equal(assembled.warnings.length, 1);
  assert.match(assembled.warnings[0], /空正文小节/);
  assert.equal(assembled.businessChapterIds.length, 0);
});

test('assembleWholeDocumentHtml: 第二个目录生成小节保留占位并告警', async () => {
  const outline = [
    { id: '1', title: '目录一', contentMode: 'directory-generate' },
    { id: '2', title: '目录二', contentMode: 'directory-generate' },
  ];
  const assembled = await assembleWholeDocumentHtml(outline);
  assert.equal((assembled.html.match(/YIBIAOTOC/g) || []).length, 1);
  assert.match(assembled.warnings[0], /多个“目录生成”小节/);
});

test('assembleWholeDocumentHtml: 顶层目录之前的章节标记为封面页且不编号，正文从 1 起编', async () => {
  const outline = [
    { id: 'cover', title: '投标文件封面', contentMode: 'template-fill' },
    { id: 'toc', title: '目录', contentMode: 'directory-generate' },
    {
      id: 'ch1', title: '第一章 商务部分', children: [
        { id: '1.1', title: '投标函', contentMode: 'template-fill' },
        { id: '1.2', title: '技术方案', contentMode: 'ai-generate', content: '正文内容' },
      ],
    },
  ];
  const assembled = await assembleWholeDocumentHtml(outline, { businessChapterIds: new Set(['cover', '1.1']) });
  // 封面商务章节：不编号、带 front + cover 标记
  assert.match(assembled.html, /<section data-yb-business-chapter="cover" data-yb-business-level="1" data-yb-business-title="投标文件封面" data-yb-anchor-start="" data-yb-anchor-end="" data-yb-front-page="true" data-yb-cover-page="true" data-yb-export-template="true" data-yb-export-page-template="business"><\/section>/);
  // 目录标题不编号、不带 cover 标记
  assert.match(assembled.html, /<section data-yb-export-template="true" data-yb-export-page-template="true"><h1>目录<\/h1>\n<p>YIBIAOTOC<\/p>/);
  // 正文从 1 起编
  assert.match(assembled.html, /<h1 data-yb-outline-number="1">第一章 商务部分<\/h1>/);
  assert.match(assembled.html, /<section data-yb-business-chapter="1\.1" data-yb-business-level="2" data-yb-business-title="投标函" data-yb-outline-number="1\.1"/);
  assert.match(assembled.html, /<h2 data-yb-outline-number="1\.2">技术方案<\/h2>/);
  assert.equal(assembled.tocId, 'toc');
});

test('assembleWholeDocumentHtml: 封面 HTML 章节单独成节并带 data-yb-cover-page', async () => {
  const outline = [
    { id: 'cover', title: '封面', contentMode: 'ai-generate', content: '封面正文' },
    { id: 'toc', title: '目录', contentMode: 'directory-generate' },
    { id: 'body', title: '正文', contentMode: 'ai-generate', content: '正文内容' },
  ];
  const assembled = await assembleWholeDocumentHtml(outline);
  assert.match(assembled.html, /<section data-yb-cover-page="true" data-yb-export-template="true" data-yb-export-page-template="true"><h1>封面<\/h1>/);
  assert.match(assembled.html, /<section data-yb-export-template="true" data-yb-export-page-template="true"><h1>目录<\/h1>/);
  assert.match(assembled.html, /<h1 data-yb-outline-number="1">正文<\/h1>/);
});


test('collectPageReferenceIds: 收集单个与起止范围页码引用', () => {
  const ids = collectPageReferenceIds(
    '见 {{YBPAGE:AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA}} 与 {{YBPAGE:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC|text}}',
  );
  assert.deepEqual([...ids].sort(), [
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    'cccccccc-cccc-cccc-cccc-cccccccccccc',
  ]);
});

test('assembleWholeDocumentHtml: 被引用小节输出起止锚点，商务章节写 section 属性', async () => {
  const idB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const idC = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const outline = [
    { id: 'toc', title: '目录', contentMode: 'directory-generate' },
    {
      id: 'sec-a', title: 'A章', children: [
        { id: 'a1', title: 'A1', contentMode: 'ai-generate', content: `见 {{YBPAGE:${idB}}} 与 {{YBPAGE:${idB}:${idC}|text}}` },
      ],
    },
    { id: idB, title: 'B章', contentMode: 'ai-generate', content: 'B正文' },
    { id: idC, title: 'C章', contentMode: 'ai-generate', content: 'C正文' },
    { id: 'biz', title: '商务章', contentMode: 'template-fill' },
  ];
  const assembled = await assembleWholeDocumentHtml(outline, {
    businessChapterIds: new Set(['biz']),
    referencedNodeIds: ['sec-a', 'biz'],
  });
  const html = assembled.html;
  const at = (text: string) => {
    const position = html.indexOf(text);
    assert.ok(position >= 0, `未找到：${text}`);
    return position;
  };
  // 父节点引用：起点在父标题前，终点在子树最后一个条目之后、下一个同级标题之前。
  assert.ok(at('<p>YIBIAOANCHOR:S:sec-a</p>\n<h1 data-yb-outline-number="1">A章</h1>') >= 0);
  const a1 = at('<h2 data-yb-outline-number="1.1">A1</h2>');
  const aEnd = at('<p>YIBIAOANCHOR:E:sec-a</p>');
  const bStart = at('<h1 data-yb-outline-number="2">B章</h1>');
  assert.ok(a1 < aEnd && aEnd < bStart);
  // 正文里的引用自动识别：sec-b 起点在 B 标题前、终点在 B 正文后；范围引用里的 sec-c 同理。
  assert.ok(at(`<p>YIBIAOANCHOR:S:${idB}</p>\n<h1 data-yb-outline-number="2">B章</h1>`) >= 0);
  const bBody = at('<p>B正文</p>');
  const bEnd = at(`<p>YIBIAOANCHOR:E:${idB}</p>`);
  const cStart = at(`<p>YIBIAOANCHOR:S:${idC}</p>\n<h1 data-yb-outline-number="3">C章</h1>`);
  assert.ok(bBody < bEnd && bEnd < cStart);
  const cBody = at('<p>C正文</p>');
  const cEnd = at(`<p>YIBIAOANCHOR:E:${idC}</p>`);
  assert.ok(cBody < cEnd);
  // 商务章节不写段落标记，改为 section 属性，由转换器直接加锚点书签。
  assert.doesNotMatch(html, /YIBIAOANCHOR:[SE]:biz/);
  assert.match(html, /<section data-yb-business-chapter="biz" data-yb-business-level="1" data-yb-business-title="商务章" data-yb-outline-number="4" data-yb-anchor-start="biz" data-yb-anchor-end="biz"/);
});
