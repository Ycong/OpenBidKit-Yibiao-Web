import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChapterContentMessages,
  buildConsistencyAuditMessages,
  buildConsistencyRepairMessages,
  computeGenerationWordTarget,
  formatAppendixSpecForPrompt,
  normalizeOutlineWordControlSnapshot,
  resolveSuccessfulSectionContent,
  stripRepeatedChapterTitle,
} from './contentGenerationHelpers';

test('does not strip the only content line when it equals the chapter title', () => {
  const result = stripRepeatedChapterTitle('签订安全保密协议', {
    id: 'mirror-22',
    title: '签订安全保密协议',
  } as any);

  assert.equal(result, '签订安全保密协议');
});

test('still strips a duplicated heading when body content remains', () => {
  const result = stripRepeatedChapterTitle('签订安全保密协议\n我方将签订安全保密协议。', {
    id: 'mirror-22',
    title: '签订安全保密协议',
  } as any);

  assert.equal(result, '我方将签订安全保密协议。');
});

test('normalizes STEP03 outline word-control snapshot for content generation', () => {
  const result = normalizeOutlineWordControlSnapshot({
    minWordsWan: 2,
    maxWordsWan: 3,
    wordsPerSectionWan: 0.25,
    forceSectionWords: true,
  });

  assert.equal(result.minimumWords, 20000);
  assert.equal(result.maximumWords, 30000);
  assert.equal(result.sectionWords, 2500);
  assert.equal(result.strictSectionWords, true);
  assert.equal(result.sectionMinimumWords, 2000);
  assert.equal(result.sectionMaximumWords, 3000);
});

test('adds STEP03 section word requirement to chapter prompt', () => {
  const wordControl = normalizeOutlineWordControlSnapshot({
    minWords: 10000,
    maxWords: 18000,
    wordsPerSection: 2000,
    forceSectionWords: true,
  });
  const generationTarget = computeGenerationWordTarget(wordControl, 10);
  const messages = buildChapterContentMessages({
    chapter: { id: '1.1', title: '服务方案', description: '描述服务方案' },
    wordControl,
    generationTarget,
  });
  const joined = messages.map((message) => message.content).join('\n');

  assert.match(joined, /本小节目标字数约/);
  assert.match(joined, /硬性上限 2400 字/);
  assert.match(joined, /绝对不得超过上限/);
});

test('prefers in-memory successful section content over stale persisted snapshot', () => {
  // full regenerate：Rule 0 把 idle 占位写进持久化快照，正文生成成功后内容只在内存 sections 里
  const content = resolveSuccessfulSectionContent(
    { s1: { status: 'success', content: '新生成的正文。' } },
    { s1: { status: 'idle', content: '' } },
    's1',
  );
  assert.equal(content, '新生成的正文。');
});

test('falls back to persisted snapshot when in-memory section has no successful content', () => {
  assert.equal(
    resolveSuccessfulSectionContent(
      { s1: { status: 'error', content: '失败残留' } },
      { s1: { status: 'success', content: '旧的正文。' } },
      's1',
    ),
    '旧的正文。',
  );
  assert.equal(
    resolveSuccessfulSectionContent(
      {},
      { s1: { status: 'success', content: '仅持久化有正文。' } },
      's1',
    ),
    '仅持久化有正文。',
  );
  assert.equal(resolveSuccessfulSectionContent(undefined, undefined, 's1'), '');
});

test('formats appendix specs with merged cells, header counts and total row', () => {
  const text = formatAppendixSpecForPrompt({
    original_title: '附表一 拟投入本工程的主要施工设备表',
    raw_text: '附表一 拟投入本工程的主要施工设备表\n注：设备进场前须提供检定证书。',
    tables_2d: [{
      logical_col_count: 4,
      header_row_count: 2,
      has_total_row: true,
      rows: [
        [{ text: '序号', rowspan: 2 }, { text: '设备名称', rowspan: 2 }, { text: '规格型号', rowspan: 2 }, { text: '数量（台）', rowspan: 2 }],
        [{ text: '拟投入', colspan: 2 }, { text: '备注', rowspan: 2 }],
        [{ text: '1' }, { text: '履带式挖掘机' }, { text: 'PC220' }, { text: '4' }],
        [{ text: '合计' }, { text: '', colspan: 3 }],
      ],
    }],
  });
  assert.match(text, /原表标题：附表一 拟投入本工程的主要施工设备表/);
  assert.match(text, /注：设备进场前须提供检定证书。/);
  assert.match(text, /逻辑列数 4，表头行数 2，含预置合计行/);
  assert.match(text, /数量（台）〔rowspan=2〕/);
  assert.match(text, /拟投入〔colspan=2〕/);
  assert.match(text, /第4行：合计 \| （空）〔colspan=3〕/);
});

test('injects appendix spec and allows Markdown tables even when plan forbids tables', () => {
  const base = {
    chapter: { id: 'app-1', title: '拟投入本工程的主要施工设备表', description: '按原表编制' },
    contentPlan: {
      writing_focus: '按原表列项',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: false, purpose: '' },
    },
  };
  const plain = buildChapterContentMessages(base).map((message) => message.content).join('\n');
  assert.match(plain, /只能使用 Markdown 段落、普通列表和加粗引导语，严禁输出 Markdown 表格或 HTML 表格/);
  const appendix = buildChapterContentMessages({
    ...base,
    appendixSpec: {
      original_title: '附表一 拟投入本工程的主要施工设备表',
      raw_text: '表底说明：设备进场前须提供检定证书。',
      tables_2d: [{
        logical_col_count: 3,
        header_row_count: 1,
        has_total_row: true,
        rows: [
          [{ text: '序号' }, { text: '设备名称' }, { text: '数量（台）' }],
          [{ text: '1' }, { text: '履带式挖掘机' }, { text: '4' }],
          [{ text: '合计' }, { text: '—' }, { text: '4' }],
        ],
      }],
    },
  }).map((message) => message.content).join('\n');
  assert.match(appendix, /可以使用 Markdown 段落、列表和表格/);
  assert.match(appendix, /招标原件工程附表原表规格（本小节表格的权威依据）/);
  assert.match(appendix, /逻辑列数 3，表头行数 1，含预置合计行/);
  assert.match(appendix, /履带式挖掘机/);
  assert.match(appendix, /表底说明：设备进场前须提供检定证书。/);
  assert.match(appendix, /必须使用 Markdown 表格输出/);
  assert.match(appendix, /不得减少行列、合并错位或编造原表没有的数据/);
});

test('一致性审计与修复消息注入原方案覆盖冲突来源段原文', () => {
  const group = {
    items: [{
      item: { id: '1.3', title: '售后服务与运维保障' },
      parentChapters: [],
      siblingChapters: [],
      content: '本工程提供三年免费质保；重大故障不予处理。',
    }],
  } as any;
  const conflict = {
    section_id: '1.3',
    section_title: '售后服务与运维保障',
    source_id: 'P002',
    source_title_path: ['售后服务'],
    source_content: '质保期内重大故障24小时内提出解决方案并组织实施。',
    missing_points: ['重大故障处理承诺相反'],
    repair_suggestion: '应将重大故障表述改为与来源段一致。',
  };
  const auditText = buildConsistencyAuditMessages({
    group,
    globalFactsText: '工期 240 日历天',
    bidAnalysisFactsText: '无',
    originalCoverageConflicts: [conflict, {
      ...conflict,
      section_id: '9.9',
      source_id: 'P999',
      source_content: '其他小节来源段不应出现在本组提示中。',
    }],
  }).map((message) => String(message.content || '')).join('\n');
  assert.match(auditText, /原方案覆盖审计发现的来源段冲突/);
  assert.match(auditText, /重大故障24小时内提出解决方案并组织实施。/);
  assert.match(auditText, /覆盖审计说明：重大故障处理承诺相反/);
  assert.match(auditText, /8\. 下方提供“原方案覆盖审计发现的来源段冲突”/);
  assert.doesNotMatch(auditText, /P999/);

  const repairText = buildConsistencyRepairMessages({
    context: { item: group.items[0].item, parentChapters: [], siblingChapters: [] } as any,
    conflicts: [{
      section_id: '1.3',
      fact_title: '原方案来源段 售后服务',
      evidence: '重大故障不予处理。',
      reason: '与原方案来源段 P002 的 24 小时解决承诺矛盾',
      severity: 'high',
    }],
    globalFactsText: '工期 240 日历天',
    bidAnalysisFactsText: '无',
    currentContent: '本工程提供三年免费质保；重大故障不予处理。',
    attempt: 1,
    tableRequirement: 'none',
    originalCoverageConflicts: [conflict],
  }).map((message) => String(message.content || '')).join('\n');
  assert.match(repairText, /原方案覆盖审计发现的来源段冲突/);
  assert.match(repairText, /质保期内重大故障24小时内提出解决方案并组织实施。/);
  assert.match(repairText, /11\. 下方提供了“原方案覆盖审计发现的来源段冲突”/);
  assert.match(repairText, /审计发现的冲突/);

  const noSourceText = buildConsistencyAuditMessages({ group }).map((message) => String(message.content || '')).join('\n');
  assert.doesNotMatch(noSourceText, /原方案覆盖审计发现的来源段冲突/);
  assert.doesNotMatch(noSourceText, /8\. 下方提供/);
});
