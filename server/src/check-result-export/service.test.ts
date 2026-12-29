import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import {
  EXCEL_TEXT_TRUNCATION_SUFFIX,
  buildDuplicateWorkbook,
  buildRejectionWorkbook,
  createDuplicateExcelExport,
  createRejectionExcelExport,
  ensureXlsxPath,
  formatDisplayTime,
  formatFileTimestamp,
  normalizeCellText,
  sanitizeFileName,
  selectCurrentDuplicateResults,
  selectCurrentRejectionResults,
  workbookToBuffer,
  duplicateSheetNames,
  rejectionSheetNames,
} from './service';

const exportedAt = new Date(2026, 11, 29, 10, 11, 12);

function readSheet(workbook: XLSX.WorkBook, name: string): unknown[][] {
  return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: '' }) as unknown[][];
}

function rejectionState() {
  return {
    bidDocuments: [
      { id: 'bid-1', fileName: '甲公司.docx' },
      { id: 'bid-2', fileName: '乙公司.docx' },
    ],
    rejectionCheckResult: {
      status: 'success',
      inputSignature: 'sig-rej',
      updatedAt: '2026-12-29 10:00:00',
      findings: [
        {
          id: 'f1',
          bidDocumentId: 'bid-2',
          type: 'invalidBid',
          severity: 'high',
          title: '缺少投标保证金',
          summary: '未提供缴纳凭证',
          requirement: '须提交保证金',
          bidEvidence: '投标文件未提及',
          riskReason: '可能被否决',
          suggestion: '补充凭证',
        },
      ],
    },
    typoCheckResult: {
      status: 'success',
      inputSignature: 'sig-bid',
      updatedAt: '2026-12-29 10:01:00',
      findings: [
        {
          id: 't1',
          bidDocumentId: 'bid-1',
          wrongText: '按装',
          correctText: '安装',
          locationHint: '第一章',
          originalExcerpt: '负责按装调试',
          reason: '同音错字',
        },
      ],
    },
    logicCheckResult: {
      status: 'success',
      inputSignature: 'sig-bid',
      updatedAt: '2026-12-29 10:02:00',
      findings: [
        {
          id: 'l1',
          bidDocumentId: 'bid-1',
          title: '工期前后矛盾',
          locationHint: '第二章',
          originalText: '30 天完工',
          fallacyReason: '与前文 60 天矛盾',
          suggestion: '统一工期',
        },
      ],
    },
  };
}

function duplicateState() {
  return {
    tenderFiles: [{ id: 'tender-1', file_name: '招标文件.docx' }],
    bidFiles: [
      { id: 'bid-1', file_name: '甲公司.docx' },
      { id: 'bid-2', file_name: '乙公司.docx' },
    ],
    metadataAnalysis: {
      status: 'success',
      signature: 'sig-dup',
      updated_at: '2026-12-29T09:00:00.000Z',
      rows: [
        {
          key: 'author',
          label: '作者',
          values: { 'bid-1': '张三', 'bid-2': '李四' },
          duplicate_file_ids: ['bid-1', 'bid-2'],
          same_day_file_ids: ['bid-1'],
        },
      ],
    },
    outlineAnalysis: {
      status: 'success',
      signature: 'sig-dup',
      updated_at: '2026-12-29T09:01:00.000Z',
      tenderMatchedItemCount: 3,
      duplicateGroups: [
        {
          id: 'g1',
          type: 'duplicate',
          title: '第一章 概述',
          score: 0.85,
          file_ids: ['bid-1', 'bid-2'],
          paths: { 'bid-1': ['第一章 概述'], 'bid-2': ['第一章 概述'] },
        },
      ],
      pairwiseSimilarities: [
        {
          file_a_id: 'bid-1',
          file_b_id: 'bid-2',
          score: 0.9,
          title_overlap: 0.8,
          path_overlap: 0.7,
          order_similarity: 0.6,
          shared_count: 4,
          risk: 'high',
        },
      ],
    },
    contentAnalysis: {
      status: 'success',
      signature: 'sig-dup',
      updated_at: '2026-12-29T09:02:00.000Z',
      tenderMatchedSentenceCount: 5,
      totalSentenceCount: 100,
      duplicateSentences: [
        {
          id: 's1',
          sentence: '这是重复句子',
          file_ids: ['bid-1', 'bid-2'],
          occurrences: { 'bid-1': 1, 'bid-2': 2 },
        },
      ],
    },
    imageAnalysis: {
      status: 'success',
      signature: 'sig-dup',
      updated_at: '2026-12-29T09:03:00.000Z',
      totalImageCount: 8,
      duplicateImages: [
        {
          id: 'i1',
          hash: 'abc123',
          file_ids: ['bid-1', 'bid-2'],
          occurrences: { 'bid-1': 1, 'bid-2': 1 },
          locations: {
            'bid-1': [{ image_index: 1, directory: '第一章', previous_sentence: '前文A' }],
            'bid-2': [],
          },
        },
      ],
    },
  };
}

test('废标检查工作簿包含 4 个工作表、概览统计与三类明细', () => {
  const request = { rejectionInputSignature: 'sig-rej', bidSignature: 'sig-bid' };
  const state = rejectionState();
  const workbook = buildRejectionWorkbook(state, request, { exportedAt });

  assert.deepEqual(workbook.SheetNames, [...rejectionSheetNames]);
  assert.equal(workbook.Props?.Title, '废标检查结果');

  const overview = readSheet(workbook, '检查概览');
  assert.deepEqual(overview[0].slice(0, 2), ['导出时间', formatDisplayTime(exportedAt)]);
  assert.deepEqual(overview[2], ['检查类型', '状态', '问题数量', '更新时间', '检查对象', '说明']);
  assert.deepEqual(overview[3], ['废标项检查', '已完成', 1, '2026-12-29 10:00:00', '甲公司.docx；乙公司.docx', '']);
  assert.deepEqual(overview[4], ['错别字检查', '已完成', 1, '2026-12-29 10:01:00', '甲公司.docx；乙公司.docx', '']);
  assert.deepEqual(overview[5], ['逻辑问题检查', '已完成', 1, '2026-12-29 10:02:00', '甲公司.docx；乙公司.docx', '']);

  const rejection = readSheet(workbook, '废标项');
  assert.deepEqual(rejection[0], ['序号', '投标文件序号', '投标文件名', '类型', '风险等级', '标题', '摘要', '招标要求', '投标证据', '风险原因', '修改建议']);
  assert.deepEqual(rejection[1], [1, 2, '乙公司.docx', '无效标', '高风险', '缺少投标保证金', '未提供缴纳凭证', '须提交保证金', '投标文件未提及', '可能被否决', '补充凭证']);
  assert.ok(workbook.Sheets['废标项']['!autofilter']);

  const typo = readSheet(workbook, '错别字');
  assert.deepEqual(typo[0], ['序号', '投标文件序号', '投标文件名', '错误文本', '建议改正', '位置', '原文摘录', '判断原因']);
  assert.deepEqual(typo[1], [1, 1, '甲公司.docx', '按装', '安装', '第一章', '负责按装调试', '同音错字']);

  const logic = readSheet(workbook, '逻辑问题');
  assert.deepEqual(logic[0], ['序号', '投标文件序号', '投标文件名', '标题', '位置', '原文', '问题原因', '修改建议']);
  assert.deepEqual(logic[1], [1, 1, '甲公司.docx', '工期前后矛盾', '第二章', '30 天完工', '与前文 60 天矛盾', '统一工期']);

  const buffer = workbookToBuffer(workbook);
  assert.ok(Buffer.isBuffer(buffer));
  const reread = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(reread.SheetNames, [...rejectionSheetNames]);
  const rereadRejection = XLSX.utils.sheet_to_json(reread.Sheets['废标项'], { header: 1 }) as unknown[][];
  assert.equal(rereadRejection[1][2], '乙公司.docx');
  assert.equal(rereadRejection[1][4], '高风险');
});

test('废标检查签名失效时不导出旧结果，空数据也能生成空工作簿', () => {
  const state = rejectionState();
  const staleRequest = { rejectionInputSignature: 'sig-old', bidSignature: 'sig-old' };
  const selected = selectCurrentRejectionResults(state, staleRequest);
  assert.equal(selected.exportable, false);
  assert.equal(selected.rejectionCheckResult.valid, false);
  assert.equal(selected.rejectionCheckResult.findings.length, 0);
  assert.equal(createRejectionExcelExport(state, staleRequest, { exportedAt }).success, false);

  const workbook = buildRejectionWorkbook(state, staleRequest, { exportedAt });
  const overview = readSheet(workbook, '检查概览');
  assert.equal(overview[3][1], '结果已失效');
  assert.equal(overview[3][2], 0);
  assert.equal(overview[3][5], '结果签名与当前检查输入不一致');
  assert.equal(readSheet(workbook, '废标项').length, 1);

  // 错别字/逻辑仅按 bidSignature 校验：bidSignature 正确时仍可导出对应结果。
  const mixed = selectCurrentRejectionResults(state, {
    rejectionInputSignature: 'sig-old',
    bidSignature: 'sig-bid',
  });
  assert.equal(mixed.exportable, true);
  assert.equal(mixed.typoCheckResult.findings.length, 1);

  // 空数据：未执行任何检查，没有可导出结果，但构建工作簿不抛错并保留表头。
  assert.equal(createRejectionExcelExport({}, {}, { exportedAt }).success, false);
  const empty = buildRejectionWorkbook({}, {}, { exportedAt });
  assert.deepEqual(empty.SheetNames, [...rejectionSheetNames]);
  const emptyOverview = readSheet(empty, '检查概览');
  assert.deepEqual(emptyOverview[3].slice(0, 3), ['废标项检查', '未执行', 0]);
});

test('废标检查成功但未发现问题时仍可导出（仅表头）', () => {
  const state = {
    bidDocuments: [{ id: 'bid-1', fileName: '甲公司.docx' }],
    rejectionCheckResult: { status: 'success', inputSignature: 'sig-rej', findings: [] },
    typoCheckResult: { status: 'success', inputSignature: 'sig-bid', findings: [] },
    logicCheckResult: { status: 'success', inputSignature: 'sig-bid', findings: [] },
  };
  const request = { rejectionInputSignature: 'sig-rej', bidSignature: 'sig-bid' };
  assert.equal(selectCurrentRejectionResults(state, request).exportable, true);
  const workbook = buildRejectionWorkbook(state, request, { exportedAt });
  const overview = readSheet(workbook, '检查概览');
  assert.equal(overview[3][1], '已完成');
  assert.equal(overview[3][2], 0);
  assert.equal(overview[3][5], '检查已完成，未发现问题');
  assert.equal(readSheet(workbook, '废标项').length, 1);
  assert.equal(readSheet(workbook, '错别字').length, 1);
  assert.equal(readSheet(workbook, '逻辑问题').length, 1);
});

test('查重工作簿包含 6 个工作表、多文件列、百分比格式与统计', () => {
  const request = { signature: 'sig-dup' };
  const state = duplicateState();
  const workbook = buildDuplicateWorkbook(state, request, { exportedAt });

  assert.deepEqual(workbook.SheetNames, [...duplicateSheetNames]);
  assert.equal(workbook.Props?.Title, '标书查重结果');

  const overview = readSheet(workbook, '查重概览');
  assert.deepEqual(overview[2], ['分析维度', '状态', '结果数量', '更新时间', '招标文件', '投标文件', '说明']);
  assert.deepEqual(overview[3], ['元数据', '已完成', 1, '2026-12-29T09:00:00.000Z', '招标文件.docx', '甲公司.docx；乙公司.docx', '']);
  assert.deepEqual(overview[4].slice(0, 3), ['目录', '已完成', 1]);
  assert.deepEqual(overview[5].slice(0, 3), ['正文', '已完成', 1]);
  assert.deepEqual(overview[6].slice(0, 3), ['图片', '已完成', 1]);
  assert.deepEqual(overview[8].slice(0, 2), ['统计项', '数值']);
  assert.deepEqual(overview[9].slice(0, 2), ['识别图片总数', 8]);
  assert.deepEqual(overview[10].slice(0, 2), ['招标目录排除数量', 3]);
  assert.deepEqual(overview[11].slice(0, 2), ['招标引用句子排除数量', 5]);
  assert.deepEqual(overview[12].slice(0, 2), ['正文句子总量', 100]);

  const metadata = readSheet(workbook, '元数据');
  assert.deepEqual(metadata[0], ['元数据项', '重复文件', '同日文件', '投标文件1：甲公司.docx', '投标文件2：乙公司.docx']);
  assert.deepEqual(metadata[1], ['作者', '甲公司.docx；乙公司.docx', '甲公司.docx', '张三', '李四']);

  const outline = readSheet(workbook, '目录重复');
  assert.deepEqual(outline[0], ['序号', '类型', '标题', '相似度', '涉及文件', '路径明细']);
  assert.equal(outline[1][0], 1);
  assert.equal(outline[1][1], '重复');
  assert.equal(outline[1][2], '第一章 概述');
  assert.equal(outline[1][3], 0.85);
  assert.equal(outline[1][4], '甲公司.docx；乙公司.docx');
  assert.equal(outline[1][5], '甲公司.docx：第一章 概述；乙公司.docx：第一章 概述');
  const outlineSheet = workbook.Sheets['目录重复'];
  assert.equal(outlineSheet[XLSX.utils.encode_cell({ r: 1, c: 3 })].z, '0.00%');

  const pairwise = readSheet(workbook, '文件相似度');
  assert.deepEqual(pairwise[0], ['文件 A', '文件 B', '综合相似度', '标题重合度', '路径重合度', '顺序相似度', '共享目录数量', '风险等级']);
  assert.deepEqual(pairwise[1], ['甲公司.docx', '乙公司.docx', 0.9, 0.8, 0.7, 0.6, 4, '高']);
  const pairwiseSheet = workbook.Sheets['文件相似度'];
  for (let column = 2; column <= 5; column += 1) {
    assert.equal(pairwiseSheet[XLSX.utils.encode_cell({ r: 1, c: column })].z, '0.00%');
  }

  const content = readSheet(workbook, '重复句子');
  assert.deepEqual(content[0], ['序号', '重复句子', '涉及文件', '各文件出现次数', '总出现次数']);
  assert.deepEqual(content[1], [1, '这是重复句子', '甲公司.docx；乙公司.docx', '甲公司.docx × 1；乙公司.docx × 2', 3]);

  const image = readSheet(workbook, '重复图片');
  assert.deepEqual(image[0], ['序号', '图片 Hash', '涉及文件', '各文件出现次数', '出现位置', '图片前文']);
  assert.deepEqual(image[1], [1, 'abc123', '甲公司.docx；乙公司.docx', '甲公司.docx × 1；乙公司.docx × 1', '甲公司.docx：第一章（图片 1）', '甲公司.docx：前文A']);

  const reread = XLSX.read(workbookToBuffer(workbook), { type: 'buffer' });
  assert.deepEqual(reread.SheetNames, [...duplicateSheetNames]);
  assert.equal((XLSX.utils.sheet_to_json(reread.Sheets['查重概览'], { header: 1 }) as unknown[][])[9][1], 8);
});

test('查重签名失效时不使用旧分析结果，空数据不抛错', () => {
  const state = duplicateState();
  const stale = createDuplicateExcelExport(state, { signature: 'sig-old' }, { exportedAt });
  assert.equal(stale.success, false);
  assert.equal(stale.message, '没有可导出的当前标书查重结果');
  const selected = selectCurrentDuplicateResults(state, { signature: 'sig-old' });
  assert.equal(selected.exportable, false);
  assert.equal(selected.metadataAnalysis.valid, false);
  assert.equal(selected.metadataAnalysis.source.rows.length, 1);

  const workbook = buildDuplicateWorkbook(state, { signature: 'sig-old' }, { exportedAt });
  const overview = readSheet(workbook, '查重概览');
  assert.equal(overview[3][1], '结果已失效');
  assert.equal(overview[3][2], 0);
  assert.equal(overview[3][6], '结果签名与当前检查输入不一致');
  assert.equal(overview[9][1], 0);
  assert.equal(readSheet(workbook, '元数据').length, 1);
  assert.equal(readSheet(workbook, '目录重复').length, 1);
  assert.equal(readSheet(workbook, '文件相似度').length, 1);
  assert.equal(readSheet(workbook, '重复句子').length, 1);
  assert.equal(readSheet(workbook, '重复图片').length, 1);

  assert.equal(createDuplicateExcelExport({}, {}, { exportedAt }).success, false);
  const empty = buildDuplicateWorkbook({}, {}, { exportedAt });
  assert.deepEqual(empty.SheetNames, [...duplicateSheetNames]);
  const emptyOverview = readSheet(empty, '查重概览');
  assert.deepEqual(emptyOverview[3].slice(0, 3), ['元数据', '未执行', 0]);
});

test('查重成功但无重复项时仍可导出，且仅用 pairwiseSimilarities 也视为有结果', () => {
  const state = {
    bidFiles: [{ id: 'bid-1', file_name: '甲公司.docx' }],
    metadataAnalysis: { status: 'success', signature: 'sig', rows: [] },
    outlineAnalysis: {
      status: 'success',
      signature: 'sig',
      duplicateGroups: [],
      pairwiseSimilarities: [],
    },
    contentAnalysis: { status: 'success', signature: 'sig', duplicateSentences: [] },
    imageAnalysis: { status: 'success', signature: 'sig', duplicateImages: [] },
  };
  assert.equal(selectCurrentDuplicateResults(state, { signature: 'sig' }).exportable, true);
  const workbook = buildDuplicateWorkbook(state, { signature: 'sig' }, { exportedAt });
  assert.equal(readSheet(workbook, '元数据')[0][3], '投标文件1：甲公司.docx');
  assert.equal(readSheet(workbook, '元数据')[0].length, 4);

  // 分析状态为 pending/error 但已有重复行时仍算可导出；outline 的 pairwise 行也算。
  const pairwiseOnly = {
    bidFiles: [{ id: 'bid-1', file_name: '甲公司.docx' }, { id: 'bid-2', file_name: '乙公司.docx' }],
    outlineAnalysis: {
      status: 'running',
      signature: 'sig',
      duplicateGroups: [],
      pairwiseSimilarities: [{ file_a_id: 'bid-1', file_b_id: 'bid-2', risk: 'medium' }],
    },
  };
  assert.equal(selectCurrentDuplicateResults(pairwiseOnly, { signature: 'sig' }).exportable, true);
  const pairwiseWorkbook = buildDuplicateWorkbook(pairwiseOnly, { signature: 'sig' }, { exportedAt });
  const pairwise = readSheet(pairwiseWorkbook, '文件相似度');
  assert.equal(pairwise[1][7], '中');
  assert.equal(pairwise[1][2], 0);
});

test('导出文件结果包含 xlsx 文件名与 buffer，并支持固定导出时间', () => {
  const result = createDuplicateExcelExport(duplicateState(), { signature: 'sig-dup' }, { exportedAt });
  assert.equal(result.success, true);
  assert.equal(result.message, 'Excel 已导出');
  assert.equal(result.fileName, `标书查重结果_${formatFileTimestamp(exportedAt)}.xlsx`);
  assert.ok(result.buffer && result.buffer.length > 0);
  const workbook = XLSX.read(result.buffer, { type: 'buffer' });
  const overview = XLSX.utils.sheet_to_json(workbook.Sheets['查重概览'], { header: 1 }) as unknown[][];
  assert.equal(overview[0][1], formatDisplayTime(exportedAt));

  const rejection = createRejectionExcelExport(
    rejectionState(),
    { rejectionInputSignature: 'sig-rej', bidSignature: 'sig-bid' },
    { exportedAt },
  );
  assert.equal(rejection.success, true);
  assert.equal(rejection.fileName, `废标检查结果_${formatFileTimestamp(exportedAt)}.xlsx`);
  assert.ok(rejection.buffer && rejection.buffer.length > 0);
});

test('单元格文本清理、超长截断与文件名处理保持桌面规则', () => {
  assert.equal(normalizeCellText(null), '');
  assert.equal(normalizeCellText(undefined), '');
  assert.equal(normalizeCellText(123), '123');
  assert.equal(normalizeCellText('a\u0000b\u0007c\u001Fd'), 'abcd');
  assert.equal(normalizeCellText('正文\uFFFE结束'), '正文结束');

  const long = 'x'.repeat(40000);
  const truncated = normalizeCellText(long);
  assert.equal(truncated.length, 32750 + EXCEL_TEXT_TRUNCATION_SUFFIX.length);
  assert.ok(truncated.length <= 32767);
  assert.ok(truncated.startsWith('x'.repeat(32750)));
  assert.ok(truncated.endsWith(EXCEL_TEXT_TRUNCATION_SUFFIX));
  // 未超长不截断
  assert.equal(normalizeCellText('正常文本'), '正常文本');

  assert.equal(sanitizeFileName('查重:结果/2026?.xlsx'), '查重_结果_2026_.xlsx');
  assert.equal(ensureXlsxPath('结果'), '结果.xlsx');
  assert.equal(ensureXlsxPath('结果.XLSX'), '结果.XLSX');
  assert.equal(formatFileTimestamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102_030405');
  assert.equal(formatDisplayTime(''), '');
  assert.equal(formatDisplayTime('not-a-date'), 'not-a-date');
});

test('长文本单元格写入工作簿后被截断，数字类型保持为数字', () => {
  const state = rejectionState();
  state.rejectionCheckResult.findings[0].summary = '长'.repeat(40000);
  const workbook = buildRejectionWorkbook(
    state,
    { rejectionInputSignature: 'sig-rej', bidSignature: 'sig-bid' },
    { exportedAt },
  );
  const sheet = workbook.Sheets['废标项'];
  const summaryCell = sheet[XLSX.utils.encode_cell({ r: 1, c: 6 })];
  assert.equal(typeof summaryCell.v, 'string');
  assert.ok(summaryCell.v.length <= 32767);
  assert.ok(summaryCell.v.endsWith(EXCEL_TEXT_TRUNCATION_SUFFIX));
  const indexCell = sheet[XLSX.utils.encode_cell({ r: 1, c: 0 })];
  assert.equal(indexCell.t, 'n');
  assert.equal(indexCell.v, 1);
});
