import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildDocxResult } from './docxBuilder';
import { displayFeasibilityAppendixValue, readFeasibilityExportContext } from './feasibilityDocx';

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

test('可研导出上下文：默认启用封面/编制说明/附表，显式 false 时关闭', () => {
  assert.equal(readFeasibilityExportContext({}), null);
  const defaults = readFeasibilityExportContext({ feasibility_options: { project_info: { projectName: '示例' } } });
  assert.ok(defaults);
  assert.equal(defaults!.includeCover, true);
  assert.equal(defaults!.includeNotes, true);
  assert.equal(defaults!.includeAppendix, true);
  assert.equal(defaults!.projectInfo.projectName, '示例');

  const disabled = readFeasibilityExportContext({
    feasibility_options: { includeCover: false, includePreparationNotes: false, includeAppendixTables: false },
  });
  assert.equal(disabled!.includeCover, false);
  assert.equal(disabled!.includeNotes, false);
  assert.equal(disabled!.includeAppendix, false);
  assert.equal(displayFeasibilityAppendixValue(''), '—');
  assert.equal(displayFeasibilityAppendixValue(' 100 万元 '), '100 万元');
});

test('可研导出：生成封面、编制说明、正文与基本情况附表', async () => {
  const result = await buildDocxResult({
    project_name: '示例产业园项目',
    outline: [{ id: '1', title: '概述', content: '这是正文内容。' }],
    feasibility_options: {
      decomposition: undefined,
      includeCover: true,
      includePreparationNotes: true,
      includeAppendixTables: true,
      preparationUnit: '示例咨询有限公司',
      securityLevel: '内部资料',
      documentCode: 'KYBG-000123',
      project_info: {
        projectName: '示例产业园项目',
        constructionUnit: '示例建设单位',
        industry: '制造业',
        location: '示例市',
        constructionContent: '新建厂房 50000 平方米',
        constructionPeriodYears: '2',
        operationPeriodYears: '20',
        totalInvestment: '100000 万元',
        fundingSource: '自筹',
      },
    },
  });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(xml, /示例产业园项目/);
  assert.match(xml, /可行性研究报告/);
  assert.match(xml, /示例咨询有限公司/);
  assert.match(xml, /KYBG-000123/);
  assert.match(xml, /可行性研究报告编制说明/);
  assert.match(xml, /项目编制人员责任签发表/);
  assert.match(xml, /这是正文内容/);
  assert.match(xml, /可研报告附表汇总/);
  assert.match(xml, /项目基本情况汇总表/);
  assert.match(xml, /新建厂房 50000 平方米/);
});

test('可研导出：关闭封面/说明/附表时不生成专属内容', async () => {
  const result = await buildDocxResult({
    project_name: '精简可研',
    outline: [{ id: '1', title: '概述', content: '正文。' }],
    feasibility_options: {
      includeCover: false,
      includePreparationNotes: false,
      includeAppendixTables: false,
      project_info: { projectName: '精简可研' },
    },
  });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.doesNotMatch(xml, /可行性研究报告编制说明/);
  assert.doesNotMatch(xml, /可研报告附表汇总/);
  assert.match(xml, /精简可研/);
  assert.match(xml, /正文。/);
});

test('可研导出：正文插图指引块转换为指引框；无 feasibility_options 时保持普通引用', async () => {
  const content = '> 📸 **【插图指引】：总平面布置图**\n> *说明：此处请插入总平面布置图与现场照片。*';
  const withFeasibility = await buildDocxResult({
    project_name: '插图可研',
    outline: [{ id: '1', title: '建设方案', content }],
    feasibility_options: { includeCover: false, includePreparationNotes: false, includeAppendixTables: false },
  });
  const xml = readZipEntry(withFeasibility.buffer, 'word/document.xml');
  assert.match(xml, /总平面布置图/);
  assert.match(xml, /规格建议：横版 16:9/);
  assert.match(xml, /F0F6FF/);

  const plain = await buildDocxResult({
    project_name: '普通导出',
    outline: [{ id: '1', title: '建设方案', content }],
  });
  const plainXml = readZipEntry(plain.buffer, 'word/document.xml');
  assert.doesNotMatch(plainXml, /规格建议：横版 16:9/);
  assert.match(plainXml, /总平面布置图/);
});
