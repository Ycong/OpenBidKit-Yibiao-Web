import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignOutlineIds,
  buildOutlineForPrompt,
  clearOutlineContent,
  collectLeaves,
  finalizeOutline,
  normalizeOutlineData,
  replaceLeafContent,
  trimToThreeLevels,
} from './outline';

test('目录规范化：去除标题编号前缀、限制三级、过滤不允许的知识库引用', () => {
  const outline = finalizeOutline([
    {
      title: '第一章 概述',
      description: '总述',
      knowledge_item_ids: ['doc1::allowed'],
      children: [
        {
          title: '1.1 项目概况',
          description: '概况',
          children: [
            {
              title: '1.1.1 项目名称',
              description: '名称',
              knowledge_item_ids: ['doc1::allowed', 'doc1::unknown'],
              children: [{ title: '第四级不应保留', description: 'x' }],
            },
          ],
        },
      ],
    },
  ], new Set(['doc1::allowed']));

  assert.equal(outline[0].id, '1');
  assert.equal(outline[0].title, '概述');
  assert.equal(outline[0].knowledge_item_ids, undefined);
  const leaf = outline[0].children![0].children![0];
  assert.equal(leaf.id, '1.1.1');
  assert.equal(leaf.title, '项目名称');
  assert.deepEqual(leaf.knowledge_item_ids, ['doc1::allowed']);
  assert.equal(leaf.children, undefined);
});

test('目录规范化：空目录抛错，根/子节点数量上限为 16/20', () => {
  assert.throws(() => finalizeOutline([]), /模型未返回可用目录/);
  const manyRoots = Array.from({ length: 20 }, (_, i) => ({ title: `章${i + 1}`, description: '' }));
  const roots = assignOutlineIds(manyRoots);
  assert.equal(roots.length, 16);
  const manyChildren = Array.from({ length: 25 }, (_, i) => ({ title: `节${i + 1}`, description: '' }));
  const tree = assignOutlineIds([{ title: '章', description: '', children: manyChildren }]);
  assert.equal(tree[0].children?.length, 20);
  assert.equal(tree[0].children?.[19].id, '1.20');
});

test('目录树助手：收集叶子、清空正文、替换叶子正文、导出提示词结构', () => {
  const outline = assignOutlineIds([{
    title: '概述',
    description: '总述',
    children: [
      { title: '项目概况', description: 'a', knowledge_item_ids: ['k1'] },
      { title: '结论', description: 'b' },
    ],
  }]);
  const leaves = collectLeaves(outline);
  assert.equal(leaves.length, 2);
  assert.deepEqual(leaves[0].trail, ['概述', '项目概况']);

  const withContent = replaceLeafContent(outline, '1.1', '正文 **加粗**');
  assert.equal(collectLeaves(withContent)[0].content, '正文 **加粗**');
  const cleared = clearOutlineContent(withContent);
  assert.equal(collectLeaves(cleared).every((item) => !item.content), true);
  assert.equal(collectLeaves(cleared)[0].id, '1.1');

  const promptData = buildOutlineForPrompt({ outline: withContent }) as { outline: Array<{ children: Array<{ content?: string; knowledge_item_ids?: string[] }> }> };
  assert.equal(promptData.outline[0].children[0].content, undefined);
  assert.deepEqual(promptData.outline[0].children[0].knowledge_item_ids, ['k1']);
});

test('normalizeOutlineData 兼容空值与裁剪', () => {
  assert.equal(normalizeOutlineData({ outline: [] }), null);
  assert.equal(normalizeOutlineData(null), null);
  const data = normalizeOutlineData({
    outline: [{ title: ' 概述 ', description: ' 说明 ', content: '正文' }],
    project_name: '示例项目',
    project_overview: '概述',
  });
  assert.ok(data);
  assert.equal(data!.outline[0].title, '概述');
  assert.equal(data!.project_name, '示例项目');
  assert.equal(trimToThreeLevels([{ title: 'a', description: '' }]).length, 1);
});
