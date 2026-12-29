import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectTemplateOutlineLeaves,
  locateChaptersInBlocks,
  type BidTemplateOutlineLeaf,
} from './bidTemplate';
import type { ListBlocksSource } from '../openxml/service';

function paragraph(index: number, text: string, heading = false, outlineLevel = 0): ListBlocksSource['blocks'][number] {
  return { index, kind: 'paragraph', heading, outline_level: outlineLevel, empty: false, text };
}

const sources: ListBlocksSource[] = [
  {
    path: 'technical-plan/tender-originals/tender-01.docx',
    blocks: [
      paragraph(0, '第一章 投标函', true, 1),
      paragraph(1, '致：采购人'),
      paragraph(2, '第二章 资格证明文件', true, 1),
      paragraph(3, '（一）营业执照'),
      paragraph(4, '（二）授权委托书'),
      paragraph(5, '第三章 技术方案', true, 1),
      paragraph(6, '3.1 总体设计'),
      paragraph(7, '3.2 实施计划'),
      paragraph(8, '第四章 已标价工程量清单', true, 1),
      paragraph(9, '工程量清单表'),
    ],
  },
];

const leaves: BidTemplateOutlineLeaf[] = [
  { id: '1', title: '投标函', contentMode: 'bid-letter' },
  { id: '2', title: '资格证明文件', contentMode: 'template-fill' },
  { id: '4', title: '已标价工程量清单', contentMode: 'priced-boq' },
  { id: '5', title: '不存在的章节', contentMode: 'template-fill' },
];

test('locateChaptersInBlocks: 按标题匹配定位块区间并止于下一个同级标题', () => {
  const { chapters, warnings } = locateChaptersInBlocks(leaves, sources);
  assert.equal(chapters.length, 3);
  assert.deepEqual(chapters[0], {
    id: '1',
    title: '投标函',
    source: 'technical-plan/tender-originals/tender-01.docx',
    start_block: 0,
    end_block: 2,
    auto_fill: false,
  });
  assert.deepEqual(chapters[1], {
    id: '2',
    title: '资格证明文件',
    source: 'technical-plan/tender-originals/tender-01.docx',
    start_block: 2,
    end_block: 5,
    auto_fill: true,
  });
  assert.equal(chapters[2].start_block, 8);
  assert.equal(chapters[2].end_block, 10);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /不存在的章节/);
});

test('locateChaptersInBlocks: rule-page 章节带 rule_page 标记', () => {
  const { chapters } = locateChaptersInBlocks([
    { id: '9', title: '评分页码检索表', contentMode: 'rule-page' },
  ], [{
    path: 'a.docx',
    blocks: [
      paragraph(0, '评分页码检索表', true, 1),
      paragraph(1, '表格内容'),
    ],
  }]);
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].rule_page, true);
  assert.equal(chapters[0].auto_fill, false);
});

test('locateChaptersInBlocks: 同一起点重复命中时后者跳过并告警', () => {
  const { chapters, warnings } = locateChaptersInBlocks([
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
    { id: '2', title: '投标函', contentMode: 'bid-letter' },
  ], sources);
  assert.equal(chapters.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /命中同一原文位置/);
});

test('locateChaptersInBlocks: 同级区间止于下一个已定位章节起点', () => {
  const { chapters } = locateChaptersInBlocks([
    { id: '1', title: '技术方案', contentMode: 'template-fill' },
    { id: '2', title: '总体设计', contentMode: 'template-fill' },
  ], [{
    path: 'a.docx',
    blocks: [
      paragraph(0, '技术方案', false),
      paragraph(1, '总体设计', false),
      paragraph(2, '实施计划', false),
    ],
  }]);
  assert.equal(chapters[0].start_block, 0);
  assert.equal(chapters[0].end_block, 1);
  assert.equal(chapters[1].start_block, 1);
  assert.equal(chapters[1].end_block, 3);
});

test('collectTemplateOutlineLeaves: 过滤目录生成与非抽取类叶子，仅保留商务模板叶子', () => {
  const outline = [
    {
      id: '1', title: '商务部分', children: [
        { id: '1.1', title: '投标函', contentMode: 'bid-letter' },
        { id: '1.2', title: '目录', contentMode: 'directory-generate' },
        { id: '1.3', title: '技术方案', contentMode: 'ai-generate' },
        { id: '1.4', title: '分项报价表', contentMode: 'itemized-pricing' },
      ],
    },
    { id: '2', title: '无 contentMode 叶子' },
  ];
  const leaves = collectTemplateOutlineLeaves(outline);
  assert.deepEqual(leaves.map((leaf) => leaf.id), ['1.1', '1.4']);
});
