import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExpansionWorkspaceModel,
  findExpansionOutlineItem,
  formatRestorationRate,
  getExpansionPhaseLabel,
  getExpansionTaskStatusLabel,
  normalizeOutlineExpansionMode,
} from './expansionWorkspace';

const outline = [
  {
    id: '1',
    title: '项目理解',
    description: '',
    children: [
      { id: '1.1', title: '建设目标', description: '', content: '已还原的原文内容' },
      { id: '1.2', title: '总体设计', description: '', content: '已扩写的正文内容更多一些' },
    ],
  },
  { id: '2', title: '实施计划', description: '' },
];

test('buildExpansionWorkspaceModel: 汇总叶子状态、还原/扩写标记与字数', () => {
  const model = buildExpansionWorkspaceModel({
    outline,
    sections: {
      '1.1': { id: '1.1', title: '建设目标', status: 'idle', content: '已还原的原文内容' },
      '1.2': { id: '1.2', title: '总体设计', status: 'success', content: '已扩写的正文内容更多一些' },
    },
    plans: {
      '1.1': {
        plan_version: 1,
        plan: {
          writing_focus: '',
          knowledge: { item_ids: [] },
          facts: { titles: [] },
          table: { needed: false, purpose: '' },
          original_material: {
            restored: true,
            optimized: false,
            source_ids: ['P001'],
            source_titles: ['原方案第一章'],
            source_hashes: [],
            restored_chars: 8,
          },
        },
      },
      '1.2': {
        plan_version: 1,
        plan: {
          writing_focus: '',
          knowledge: { item_ids: [] },
          facts: { titles: [] },
          table: { needed: false, purpose: '' },
          original_material: {
            restored: true,
            optimized: true,
            source_ids: ['P002'],
            source_titles: ['原方案第二章'],
            source_hashes: [],
            restored_chars: 10,
          },
        },
      },
    },
  });

  assert.equal(model.rows.map((row) => row.id).join(','), '1,1.1,1.2,2');
  assert.equal(model.rows[0].isLeaf, false);
  assert.equal(model.rows[0].status, 'success');
  assert.equal(model.leafCount, 3);
  assert.equal(model.completedCount, 2);
  assert.equal(model.optimizedCount, 1);
  assert.equal(model.restoredCount, 2);
  assert.equal(model.leaves.find((row) => row.id === '1.1')?.statusLabel, '已还原');
  assert.equal(model.leaves.find((row) => row.id === '1.2')?.statusLabel, '已扩写');
  assert.equal(model.leaves.find((row) => row.id === '2')?.statusLabel, '待生成');
  assert.equal(model.leaves.find((row) => row.id === '1.1')?.restoredSegments, 1);
  assert.deepEqual(model.leaves.find((row) => row.id === '1.2')?.parentTitles, ['项目理解']);
  assert.ok(model.totalWords > 0);
});

test('buildExpansionWorkspaceModel: 运行与失败状态优先于已有内容', () => {
  const model = buildExpansionWorkspaceModel({
    outline: [{ id: '1', title: 'A', description: '', content: '旧正文' }],
    sections: { '1': { id: '1', title: 'A', status: 'running', content: '旧正文' } },
    plans: {},
  });
  assert.equal(model.leaves[0].status, 'running');
  assert.equal(model.leaves[0].statusLabel, '生成中');
});

test('findExpansionOutlineItem: 递归查找节点，未找到返回 null', () => {
  assert.equal(findExpansionOutlineItem(outline as never, '1.2')?.title, '总体设计');
  assert.equal(findExpansionOutlineItem(outline as never, 'missing'), null);
});

test('阶段/任务/还原率文案与目录模式归一化', () => {
  assert.equal(getExpansionPhaseLabel('restoring'), '原方案还原');
  assert.equal(getExpansionPhaseLabel('unknown'), '处理中');
  assert.equal(getExpansionTaskStatusLabel('paused'), '已暂停');
  assert.equal(getExpansionTaskStatusLabel(''), '未开始');
  assert.equal(formatRestorationRate(66.666), '66.7%');
  assert.equal(formatRestorationRate(null), '—');
  assert.equal(normalizeOutlineExpansionMode('original-only'), 'original-only');
  assert.equal(normalizeOutlineExpansionMode('ai-complement'), 'ai-complement');
  assert.equal(normalizeOutlineExpansionMode('unknown'), 'ai-complement');
});
