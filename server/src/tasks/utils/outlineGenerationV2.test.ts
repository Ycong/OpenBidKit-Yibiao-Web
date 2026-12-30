import assert from 'node:assert/strict';
import test from 'node:test';
import * as V2 from './outlineGenerationV2';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('validateOutlineOutput: 新节点分配 UUID、保留分类并重算 number', () => {
  const report = V2.validateOutlineOutput(JSON.stringify({
    outline: [
      {
        id: null,
        title: '技术方案',
        description: '技术方案',
        children: [
          { id: null, title: '总体方案', description: '总体方案', content_mode: 'ai-generate' },
          { id: null, title: '评分应答', description: '应答表', content_mode: 'rule-page', rule_basis: 'both' },
        ],
      },
    ],
  }));
  assert.deepEqual(report.issues, []);
  const root = report.value.outline[0];
  assert.match(root.id, UUID_RE);
  assert.equal(root.number, '1');
  assert.equal(root.children[0].content_mode, 'ai-generate');
  assert.equal(root.children[1].rule_basis, 'both');
  assert.match(root.children[0].id, UUID_RE);
});

test('validateOutlineOutput: 拒绝未知 ID、重复 ID 与多个 priced-boq', () => {
  const unknown = V2.validateOutlineOutput(JSON.stringify({
    outline: [{ id: UUID_A, title: '未知', description: '未知', content_mode: 'ai-generate' }],
  }));
  assert.ok(unknown.issues.some((issue) => /未知 ID/.test(issue.message)));

  const duplicate = V2.validateOutlineOutput(JSON.stringify({
    outline: [
      { id: UUID_A, title: '甲', description: '甲', content_mode: 'ai-generate' },
      { id: UUID_A, title: '乙', description: '乙', content_mode: 'ai-generate' },
    ],
  }), new Set([UUID_A]));
  assert.ok(duplicate.issues.some((issue) => /ID 重复/.test(issue.message)));

  const boq = V2.validateOutlineOutput(JSON.stringify({
    outline: [
      { id: null, title: '总价扉页', description: '扉页', content_mode: 'priced-boq' },
      { id: null, title: '计价表', description: '计价', content_mode: 'priced-boq' },
    ],
  }));
  assert.ok(boq.issues.some((issue) => /最多只能有 1 个/.test(issue.message)));
});

test('validateScorePlanningOutline: 锁定的已确认目录必须原样保留，允许批准新增一级目录', () => {
  const confirmed = [{ id: UUID_A, title: '技术方案', description: '技术方案', content_mode: 'ai-generate' }];
  const plan = {
    allow_root_changes: false,
    branches: [{
      node_id: UUID_A,
      node_title: '技术方案',
      score_item_level: 1,
      mappings: [{ requirement_id: 'R1', target_title: '技术方案' }],
    }],
    extra_titles: [],
  };
  const ok = V2.validateScorePlanningOutline(
    JSON.stringify({ outline: confirmed }),
    plan,
    confirmed,
  );
  assert.deepEqual(ok.issues, []);

  const changed = V2.validateScorePlanningOutline(
    JSON.stringify({ outline: [{ ...confirmed[0], title: '技术方案（改名）' }] }),
    plan,
    confirmed,
  );
  assert.ok(changed.issues.some((issue) => /必须全部原样保留/.test(issue.message)));

  const approvedPlan = {
    allow_root_changes: true,
    branches: [
      ...plan.branches,
      {
        node_id: null,
        node_title: '新增技术方案',
        score_item_level: 1,
        mappings: [{ requirement_id: 'R2', target_title: '新增技术方案' }],
      },
    ],
    extra_titles: [],
  };
  const added = V2.validateScorePlanningOutline(
    JSON.stringify({
      outline: [
        ...confirmed,
        { id: null, title: '新增技术方案', description: '新增', content_mode: 'ai-generate' },
      ],
    }),
    approvedPlan,
    confirmed,
  );
  assert.deepEqual(added.issues, []);
  const addedRoot = added.value[V2.OUTLINE_OUTPUT_FILE].outline[1];
  assert.match(addedRoot.id, UUID_RE);
  assert.equal(added.value[V2.SCORE_DIRECTORY_PLAN_FILE].branches[1].node_id, addedRoot.id);
});

test('collectConfirmedOutlineIssues: 非挂载节点不得扩展，挂载节点可向下扩展', () => {
  const confirmed = [
    { id: UUID_A, title: '投标函', description: '投标函', content_mode: 'template-fill' },
    { id: UUID_B, title: '技术方案', description: '技术方案', content_mode: 'ai-generate' },
  ];
  const nonAnchor = V2.collectConfirmedOutlineIssues(
    [
      { ...confirmed[0], children: [{ id: UUID_C, title: '新增', description: '新增', content_mode: 'template-fill' }] },
      confirmed[1],
    ],
    confirmed,
    new Set([UUID_B]),
  );
  assert.ok(nonAnchor.some((issue) => /不是技术方案挂载节点/.test(issue.message)));

  const anchor = V2.collectConfirmedOutlineIssues(
    [
      confirmed[0],
      {
        ...confirmed[1],
        children: [{ id: UUID_C, title: '技术子项', description: '技术子项', content_mode: 'ai-generate' }],
      },
    ],
    confirmed,
    new Set([UUID_B]),
  );
  assert.deepEqual(anchor, []);
});

test('deriveTargetLeafCount / enforceMinimumLeafTarget / word control conversion', () => {
  assert.equal(V2.deriveTargetLeafCount({ minimumWords: 0, maximumWords: 0, sectionWords: 0 }), null);
  assert.equal(V2.deriveTargetLeafCount({ minimumWords: 12000, maximumWords: 12000, sectionWords: 3000 }), 4);
  assert.equal(V2.deriveTargetLeafCount({ minimumWords: 0, maximumWords: 12000, sectionWords: 3000 }), 2);
  assert.equal(V2.deriveTargetLeafCount({ minimumWords: 12000, maximumWords: 0, sectionWords: 3000 }), 6);
  assert.equal(V2.enforceMinimumLeafTarget(1, 0, 2), 2);
  assert.equal(V2.enforceMinimumLeafTarget(null, 0, 2), null);
  const words = V2.wordControlOptionsFromWeb({ minWordsWan: 0.6, maxWordsWan: 0.6, wordsPerSectionWan: 0.3 });
  assert.deepEqual(words, { minimumWords: 6000, maximumWords: 6000, sectionWords: 3000 });
  assert.equal(V2.deriveTargetLeafCount(words), 2);
});

test('buildOutlineReviewContext 汇总叶子数量、结构、评分映射覆盖率', () => {
  const outline = {
    outline: [
      {
        id: UUID_A,
        title: '技术方案',
        description: '技术方案',
        content_mode: 'ai-generate',
        children: [
          { id: UUID_B, title: '评分项一', description: '一', content_mode: 'ai-generate' },
          { id: UUID_C, title: '评分项二', description: '二', content_mode: 'ai-generate' },
        ],
      },
    ],
  };
  const plan = {
    branches: [{
      node_id: UUID_A,
      node_title: '技术方案',
      score_item_level: 2,
      mappings: [
        { requirement_id: 'R1', target_title: '评分项一' },
        { requirement_id: 'R2', target_title: '评分项二' },
      ],
    }],
    extra_titles: [],
  };
  const context = V2.buildOutlineReviewContext({ outline, scoreDirectoryPlan: plan, targetLeafCount: 2 });
  assert.equal(context.leaf_count.current_ai_generate, 2);
  assert.equal(context.leaf_count.target, 2);
  assert.equal(context.leaf_count.within_acceptable_range, true);
  assert.equal(context.structure.max_depth, 2);
  assert.equal(context.structure.valid, true);
  assert.equal(context.score_mapping.valid, true);
  assert.equal(context.score_mapping.branches[0].missing_titles.length, 0);
});

test('isMissingTechnicalScoreItems 识别解析协议中的无评分项标记', () => {
  assert.equal(V2.isMissingTechnicalScoreItems('未提取到'), true);
  assert.equal(V2.isMissingTechnicalScoreItems('## 技术评分项\n没有提及\n\n## 技术评分要求\n- 无'), true);
  assert.equal(V2.isMissingTechnicalScoreItems('## 技术评分项\n1. 技术方案\n\n## 技术评分要求\n- 优秀'), false);
});

test('acceptAgentOutline 保留 UUID、编号、选中阶段字段，并丢弃 source/post_award', () => {
  const accepted = V2.acceptAgentOutline([{
    id: UUID_A,
    title: '投标函',
    description: '投标函',
    content_mode: 'template-fill',
    source: { start: 1, end: 2 },
    post_award: true,
  }], new Set([UUID_A]));
  assert.equal(accepted[0].id, UUID_A);
  assert.equal(accepted[0].number, '1');
  assert.equal(accepted[0].source, undefined);
  assert.equal(accepted[0].post_award, undefined);
});
